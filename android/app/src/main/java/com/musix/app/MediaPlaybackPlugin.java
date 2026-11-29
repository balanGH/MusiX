package com.musix.app;

import android.Manifest;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Build;
import android.util.Base64;
import android.webkit.WebView;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;

/**
 * MediaPlayback: the JS side of PlaybackService.
 *
 * Source of truth: native/android/MediaPlaybackPlugin.java in the MusiX repo.
 * scripts/apply-android-native.mjs copies it into the generated android/
 * project and registers it in MainActivity; edit the repo copy, not the copy.
 *
 * JS (src/app/nativePlayback.ts) calls update() whenever the track or the play
 * state changes, and stop() when the queue is emptied. Notification, lock
 * screen and headset buttons come back as "action" events, which JS turns into
 * player calls, so the player in the WebView stays the only source of truth.
 */
@CapacitorPlugin(
    name = "MediaPlayback",
    permissions = {
        // Android 13+: without it the service still runs and protects playback,
        // but its notification (and lock screen controls) are hidden.
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
    }
)
public class MediaPlaybackPlugin extends Plugin {

    /** Decoded once per track, not on every play/pause update. */
    private String artworkKey = null;
    private Bitmap artworkBitmap = null;

    @Override
    public void load() {
        keepRendererImportant();
        PlaybackService.setListener((action, positionMs) -> {
            JSObject event = new JSObject();
            event.put("action", action);
            if (positionMs >= 0) event.put("positionMs", positionMs);
            // retainUntilConsumed: a press that lands while the WebView is
            // still waking up is delivered once a listener attaches.
            notifyListeners("action", event, true);
        });
    }

    /**
     * The WebView renders, and plays audio, in a separate process whose
     * priority follows the app's. Asked for explicitly so that renderer is not
     * demoted while MusiX is out of sight, which would let Android reclaim it
     * mid-song even with the playback service running. Lives here rather than
     * in MainActivity so the apply script needs to add nothing beyond the
     * plugin registration.
     */
    private void keepRendererImportant() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || getActivity() == null) return;
        getActivity().runOnUiThread(() -> {
            WebView webView = getBridge() == null ? null : getBridge().getWebView();
            if (webView != null) webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        });
    }

    @Override
    protected void handleOnDestroy() {
        PlaybackService.setListener(null);
        PlaybackService.shutdown();
        super.handleOnDestroy();
    }

    @PluginMethod
    public void update(PluginCall call) {
        PlaybackService.State state = new PlaybackService.State();
        state.title = call.getString("title", "");
        state.artist = call.getString("artist", "");
        state.album = call.getString("album", "");
        state.playing = Boolean.TRUE.equals(call.getBoolean("playing", false));
        state.positionMs = millis(call, "positionMs");
        state.durationMs = millis(call, "durationMs");
        state.artwork = artwork(call.getString("artworkKey"), call.getString("artwork"));
        PlaybackService.update(getContext(), state);
        call.resolve();
    }

    /**
     * A non-negative whole number of milliseconds. Not call.getLong(): that
     * only accepts a value parsed as a Long, and JSON parses anything that
     * fits in an int as an Integer, so a 3-minute song would read as 0.
     */
    private static long millis(PluginCall call, String name) {
        Object value = call.getData().opt(name);
        return value instanceof Number ? Math.max(0L, ((Number) value).longValue()) : 0L;
    }

    @PluginMethod
    public void stop(PluginCall call) {
        PlaybackService.shutdown();
        call.resolve();
    }

    /**
     * The cover as a bitmap. JS sends the base64 bytes only when the track
     * changes and a key on every update; the same key reuses the decoded copy.
     */
    private Bitmap artwork(String key, String base64) {
        if (key == null || key.isEmpty()) {
            artworkKey = null;
            artworkBitmap = null;
            return null;
        }
        if (key.equals(artworkKey) && (base64 == null || base64.isEmpty())) return artworkBitmap;
        artworkKey = key;
        artworkBitmap = null;
        if (base64 == null || base64.isEmpty()) return null;
        try {
            byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
            BitmapFactory.Options options = new BitmapFactory.Options();
            // Notification art is shown at most a few hundred pixels across.
            options.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
            int sample = 1;
            while (options.outWidth / (sample * 2) >= 512 && options.outHeight / (sample * 2) >= 512) sample *= 2;
            options.inJustDecodeBounds = false;
            options.inSampleSize = sample;
            artworkBitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
        } catch (IllegalArgumentException | OutOfMemoryError error) {
            artworkBitmap = null;
        }
        return artworkBitmap;
    }
}
