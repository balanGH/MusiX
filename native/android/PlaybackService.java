package com.musix.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.drawable.Icon;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;

/**
 * PlaybackService: keeps MusiX alive and audible while it is in the background.
 *
 * Source of truth: native/android/PlaybackService.java in the MusiX repo.
 * scripts/apply-android-native.mjs copies it into the generated android/
 * project; edit the repo copy, not the copy.
 *
 * Why it exists. The audio itself plays inside the WebView. Without this
 * service, once the user switches to another app Android sees MusiX as an idle
 * background app: it is frozen or killed within minutes (sooner on Xiaomi,
 * Samsung, Oppo and friends), and the music stops. A foreground service of type
 * `mediaPlayback` with its ongoing notification is the platform's contract for
 * "this app is playing music", and it is what raises the app, and the WebView's
 * renderer process with it, to a priority the system leaves running.
 *
 * It also gives MusiX what the WebView cannot: a media notification and lock
 * screen controls (Android's WebView ignores navigator.mediaSession), Bluetooth
 * headset buttons through a MediaSession, and a partial wake lock while
 * playing so the CPU keeps decoding with the screen off.
 *
 * The service never decodes audio. MediaPlaybackPlugin pushes the current track
 * and play state in; button presses go back out to JS, which owns playback.
 *
 * Framework classes only (android.media.session, Notification.MediaStyle), so
 * no androidx.media dependency has to be added to the Gradle project.
 */
public class PlaybackService extends Service {

    private static final String TAG = "MusiX/Playback";
    private static final String CHANNEL_ID = "musix_playback";
    private static final int NOTIFICATION_ID = 7341;

    static final String ACTION_UPDATE = "com.musix.app.playback.UPDATE";
    static final String ACTION_PLAY = "com.musix.app.playback.PLAY";
    static final String ACTION_PAUSE = "com.musix.app.playback.PAUSE";
    static final String ACTION_NEXT = "com.musix.app.playback.NEXT";
    static final String ACTION_PREVIOUS = "com.musix.app.playback.PREVIOUS";
    static final String ACTION_DISMISS = "com.musix.app.playback.DISMISS";

    /** What the notification shows. Written by the plugin, read here. */
    static final class State {
        String title = "";
        String artist = "";
        String album = "";
        boolean playing = false;
        long positionMs = 0;
        long durationMs = 0;
        Bitmap artwork = null;
    }

    /** Where button presses go: MediaPlaybackPlugin, while the bridge is alive. */
    interface ActionListener {
        void onAction(String action, long positionMs);
    }

    private static final Object LOCK = new Object();
    private static State state = new State();
    private static volatile PlaybackService instance;
    private static volatile ActionListener listener;

    private final Handler main = new Handler(Looper.getMainLooper());
    private MediaSession session;
    private PowerManager.WakeLock wakeLock;

    // ------------------------------------------------------------------------
    // Static API used by the plugin
    // ------------------------------------------------------------------------

    static void setListener(ActionListener next) {
        listener = next;
    }

    /** Publish a new state, starting the service if it is not running yet. */
    static void update(Context context, State next) {
        synchronized (LOCK) {
            state = next;
        }
        PlaybackService running = instance;
        if (running != null) {
            running.main.post(running::refresh);
            return;
        }
        // Only start for actual playback: a paused, restored session on launch
        // has no business putting an ongoing notification up.
        if (!next.playing) return;
        Intent intent = new Intent(context, PlaybackService.class).setAction(ACTION_UPDATE);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent);
            } else {
                context.startService(intent);
            }
        } catch (RuntimeException error) {
            // Android 12+ refuses to start a foreground service while the app
            // is in the background (ForegroundServiceStartNotAllowedException).
            // Playback still works in the foreground; it just is not protected.
            Log.w(TAG, "could not start the playback service", error);
        }
    }

    /** Take the notification down and stop protecting the process. */
    static void shutdown() {
        PlaybackService running = instance;
        if (running != null) running.main.post(running::stopEverything);
    }

    private static State snapshot() {
        synchronized (LOCK) {
            return state;
        }
    }

    // ------------------------------------------------------------------------
    // Lifecycle
    // ------------------------------------------------------------------------

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        createChannel();

        session = new MediaSession(this, "MusiX");
        session.setCallback(
            new MediaSession.Callback() {
                @Override
                public void onPlay() {
                    dispatch("play", -1);
                }

                @Override
                public void onPause() {
                    dispatch("pause", -1);
                }

                @Override
                public void onSkipToNext() {
                    dispatch("next", -1);
                }

                @Override
                public void onSkipToPrevious() {
                    dispatch("previous", -1);
                }

                @Override
                public void onStop() {
                    dispatch("pause", -1);
                }

                @Override
                public void onSeekTo(long positionMs) {
                    dispatch("seekTo", positionMs);
                }
            },
            main
        );
        Intent launch = getPackageManager().getLaunchIntentForPackage(getPackageName());
        if (launch != null) {
            session.setSessionActivity(
                PendingIntent.getActivity(this, 0, launch, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT)
            );
        }
        session.setActive(true);

        PowerManager power = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (power != null) {
            wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "MusiX:playback");
            wakeLock.setReferenceCounted(false);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? null : intent.getAction();

        // Every start must reach startForeground() within a few seconds, or
        // Android kills the app, so this runs first, whatever the action.
        goForeground();

        if (ACTION_PLAY.equals(action)) dispatch("play", -1);
        else if (ACTION_PAUSE.equals(action)) dispatch("pause", -1);
        else if (ACTION_NEXT.equals(action)) dispatch("next", -1);
        else if (ACTION_PREVIOUS.equals(action)) dispatch("previous", -1);
        else if (ACTION_DISMISS.equals(action)) {
            // Swiped away while paused: stop holding the app in memory.
            dispatch("pause", -1);
            stopEverything();
        }

        // Not sticky: if the system does kill the process, a restarted service
        // with no WebView behind it would be a notification for nothing.
        return START_NOT_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // The user swiped MusiX out of Recents. Keep playing only if music is
        // actually playing, as every music app does; otherwise go away.
        if (!snapshot().playing) stopEverything();
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        instance = null;
        releaseWakeLock();
        if (session != null) {
            session.setActive(false);
            session.release();
            session = null;
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    // ------------------------------------------------------------------------
    // Internals
    // ------------------------------------------------------------------------

    private void dispatch(String action, long positionMs) {
        ActionListener target = listener;
        if (target != null) target.onAction(action, positionMs);
    }

    private void goForeground() {
        Notification notification = buildNotification(snapshot());
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
        } catch (RuntimeException error) {
            Log.w(TAG, "startForeground failed", error);
            stopSelf();
        }
    }

    /** Apply the latest state to the session, the wake lock and the notification. */
    private void refresh() {
        State current = snapshot();
        updateSession(current);
        if (current.playing) acquireWakeLock();
        else releaseWakeLock();
        // Stays a foreground service while paused, so Play from the
        // notification or a headset needs no new (background) service start,
        // which Android 12+ would refuse. The notification becomes dismissible
        // instead, and dismissing it stops the service.
        NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager != null) manager.notify(NOTIFICATION_ID, buildNotification(current));
    }

    private void stopEverything() {
        releaseWakeLock();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            stopForeground(true);
        }
        stopSelf();
    }

    private void updateSession(State current) {
        if (session == null) return;
        MediaMetadata.Builder metadata = new MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, current.title)
            .putString(MediaMetadata.METADATA_KEY_ARTIST, current.artist)
            .putString(MediaMetadata.METADATA_KEY_ALBUM, current.album)
            .putLong(MediaMetadata.METADATA_KEY_DURATION, current.durationMs);
        if (current.artwork != null) metadata.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, current.artwork);
        session.setMetadata(metadata.build());

        long actions =
            PlaybackState.ACTION_PLAY |
            PlaybackState.ACTION_PAUSE |
            PlaybackState.ACTION_PLAY_PAUSE |
            PlaybackState.ACTION_SKIP_TO_NEXT |
            PlaybackState.ACTION_SKIP_TO_PREVIOUS |
            PlaybackState.ACTION_SEEK_TO |
            PlaybackState.ACTION_STOP;
        // The position and speed let the lock screen run its own progress bar
        // between updates; JS only reports on play, pause, seek and track change.
        session.setPlaybackState(
            new PlaybackState.Builder()
                .setActions(actions)
                .setState(
                    current.playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED,
                    current.positionMs,
                    current.playing ? 1f : 0f,
                    SystemClock.elapsedRealtime()
                )
                .build()
        );
    }

    private Notification buildNotification(State current) {
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(this, CHANNEL_ID)
            : new Notification.Builder(this);

        builder
            .setSmallIcon(R.drawable.ic_stat_musix)
            .setContentTitle(current.title.isEmpty() ? "MusiX" : current.title)
            .setContentText(current.artist)
            .setSubText(current.album.isEmpty() ? null : current.album)
            .setLargeIcon(current.artwork)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setOngoing(current.playing)
            .setDeleteIntent(serviceIntent(ACTION_DISMISS, 4));

        if (session != null && session.getController().getSessionActivity() != null) {
            builder.setContentIntent(session.getController().getSessionActivity());
        }

        builder.addAction(action(android.R.drawable.ic_media_previous, "Previous", ACTION_PREVIOUS, 1));
        builder.addAction(
            current.playing
                ? action(android.R.drawable.ic_media_pause, "Pause", ACTION_PAUSE, 2)
                : action(android.R.drawable.ic_media_play, "Play", ACTION_PLAY, 3)
        );
        builder.addAction(action(android.R.drawable.ic_media_next, "Next", ACTION_NEXT, 5));

        Notification.MediaStyle style = new Notification.MediaStyle().setShowActionsInCompactView(0, 1, 2);
        if (session != null) style.setMediaSession(session.getSessionToken());
        builder.setStyle(style);

        return builder.build();
    }

    private Notification.Action action(int icon, String title, String intentAction, int requestCode) {
        return new Notification.Action.Builder(
            Icon.createWithResource(this, icon),
            title,
            serviceIntent(intentAction, requestCode)
        ).build();
    }

    private PendingIntent serviceIntent(String action, int requestCode) {
        Intent intent = new Intent(this, PlaybackService.class).setAction(action);
        int flags = PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT;
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? PendingIntent.getForegroundService(this, requestCode, intent, flags)
            : PendingIntent.getService(this, requestCode, intent, flags);
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null || manager.getNotificationChannel(CHANNEL_ID) != null) return;
        // Low importance: shown in the shade and on the lock screen, no sound or pop-up.
        NotificationChannel channel = new NotificationChannel(CHANNEL_ID, "Playback", NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("Shows what is playing, with controls, while MusiX plays in the background.");
        channel.setShowBadge(false);
        manager.createNotificationChannel(channel);
    }

    private void acquireWakeLock() {
        // Re-acquired on each play state update, so the timeout only ever ends
        // a wake lock that something forgot to release.
        if (wakeLock != null) wakeLock.acquire(6 * 60 * 60 * 1000L);
    }

    private void releaseWakeLock() {
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
    }
}
