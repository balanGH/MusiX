/**
 * Background playback in the Android app.
 *
 * The audio plays in the WebView, which on its own gives Android no reason to
 * keep MusiX running once the user switches app: within minutes the process
 * is frozen or killed and the music stops. The MediaPlayback plugin
 * (native/android/MediaPlaybackPlugin.java) runs a foreground service with a
 * media notification while something plays, which is the platform's own
 * "this app is playing music" contract. It also brings the lock screen and
 * notification controls the WebView cannot provide, and Bluetooth headset
 * buttons.
 *
 * This module mirrors the player into that service and routes its buttons
 * back. The player stays the only source of truth; the service only shows it.
 *
 * A no-op in a browser tab, where the Media Session API already does this job.
 */

import { getArtwork } from '@core/db/repositories/artwork';
import { createLogger } from '@core/logger';
import { addNativeListener, callNative, hasNativePlugin, isNativeApp } from '@core/platform/native';
import type { Track } from '@core/types';
import { playerActions, usePlayer, usePlayerPosition } from '@state/playerStore';

const log = createLogger('native:playback');

interface PlaybackUpdate {
  title: string;
  artist: string;
  album: string;
  playing: boolean;
  positionMs: number;
  durationMs: number;
  /** Identifies the cover; the bytes are only sent when it changes. */
  artworkKey: string | null;
  /** Base64 image bytes, sent once per cover. */
  artwork?: string;
}

interface PlaybackAction {
  action: 'play' | 'pause' | 'next' | 'previous' | 'seekTo';
  positionMs?: number;
}

const PLUGIN = 'MediaPlayback';

// Through the bridge the shell injects, not @capacitor/core, like every other
// native call in MusiX: the web build carries no Capacitor code (see
// core/platform/native.ts).
const MediaPlayback = {
  update: (options: PlaybackUpdate) => callNative<void>(PLUGIN, 'update', options),
  stop: () => callNative<void>(PLUGIN, 'stop'),
  requestPermissions: () => callNative<unknown>(PLUGIN, 'requestPermissions'),
};

/** A jump bigger than this between reports is a seek, worth telling the lock screen. */
const SEEK_THRESHOLD_SEC = 2;

let started = false;
const NOTHING = () => undefined;

/**
 * Start mirroring the player into the native service. Idempotent.
 *
 * Returns a function that undoes it, for tests; the app never stops it.
 */
export async function initNativePlayback(): Promise<() => void> {
  if (started || !isNativeApp()) return NOTHING;
  started = true;

  // An APK built before this plugin existed: playback works, in the
  // foreground only, exactly as before.
  const removeListener = hasNativePlugin(PLUGIN)
    ? addNativeListener<PlaybackAction>(PLUGIN, 'action', onAction)
    : null;
  if (!removeListener) {
    log.warn('MediaPlayback plugin unavailable; no background playback');
    started = false;
    return NOTHING;
  }

  let sentArtworkKey: string | null = null;
  let askedForNotifications = false;
  let active = false;
  /** What the service was last told, to spot seeks between state changes. */
  let reported = { positionSec: 0, at: 0, playing: false };

  const push = async () => {
    const { track, status } = usePlayer.getState();
    const playing = status === 'playing' || status === 'loading';

    if (!track || status === 'idle') {
      if (active) {
        active = false;
        sentArtworkKey = null;
        await MediaPlayback.stop().catch(() => undefined);
      }
      return;
    }

    // Nothing to protect until something has actually played: a restored,
    // paused session on launch must not put an ongoing notification up.
    if (!active && !playing) return;
    active = true;

    // Android 13+ hides a service's notification without this permission.
    // Asked once, at the first Play, when the reason is obvious. The service
    // keeps playback alive whatever the answer.
    if (!askedForNotifications) {
      askedForNotifications = true;
      void MediaPlayback.requestPermissions().catch(() => undefined);
    }

    const { positionSec, durationSec } = usePlayerPosition.getState();
    const artworkKey = track.artworkId ?? null;
    const update: PlaybackUpdate = {
      title: track.title,
      artist: track.artist,
      album: track.album,
      playing: status === 'playing',
      positionMs: Math.round(positionSec * 1000),
      durationMs: Math.round((durationSec > 0 ? durationSec : track.durationMs / 1000) * 1000),
      artworkKey,
    };
    if (artworkKey !== sentArtworkKey) {
      const encoded = await encodeArtwork(track);
      // The track changed again while the cover was read; that push wins.
      if (usePlayer.getState().track?.id !== track.id) return;
      if (encoded) update.artwork = encoded;
      sentArtworkKey = artworkKey;
    }

    reported = { positionSec, at: performance.now(), playing: update.playing };
    await MediaPlayback.update(update).catch((error) => log.warn('update failed', error));
  };

  let queued: Promise<void> = Promise.resolve();
  const schedule = () => {
    // Serialised, so a slow artwork read cannot let an older state land last.
    queued = queued.then(push, push);
  };

  const unsubscribePlayer = usePlayer.subscribe((state, previous) => {
    if (state.track?.id !== previous.track?.id || state.status !== previous.status) schedule();
  });

  const unsubscribePosition = usePlayerPosition.subscribe((state) => {
    if (!active) return;
    const elapsed = reported.playing ? (performance.now() - reported.at) / 1000 : 0;
    if (Math.abs(state.positionSec - (reported.positionSec + elapsed)) > SEEK_THRESHOLD_SEC) schedule();
  });

  schedule();

  return () => {
    unsubscribePlayer();
    unsubscribePosition();
    removeListener();
    started = false;
  };
}

function onAction({ action, positionMs }: PlaybackAction): void {
  const status = usePlayer.getState().status;
  switch (action) {
    case 'play':
      if (status !== 'playing') void playerActions.toggle();
      return;
    case 'pause':
      if (status === 'playing') void playerActions.toggle();
      return;
    case 'next':
      void playerActions.next();
      return;
    case 'previous':
      void playerActions.previous();
      return;
    case 'seekTo':
      if (typeof positionMs === 'number') playerActions.seek(positionMs / 1000);
      return;
  }
}

/** The track's cover as base64, for the notification and lock screen. */
async function encodeArtwork(track: Track): Promise<string | null> {
  if (!track.artworkId) return null;
  try {
    const stored = await getArtwork(track.artworkId);
    // The full image, not the grid thumbnail: the lock screen shows it large.
    // The plugin downsamples it to notification size.
    const blob = stored?.data ?? stored?.thumb;
    if (!blob) return null;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  } catch (error) {
    log.warn('could not read the cover for the notification', error);
    return null;
  }
}
