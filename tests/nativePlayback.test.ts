/**
 * Background playback in the Android app (src/app/nativePlayback.ts): what the
 * native MediaPlayback service is told, and what its buttons do, over a mocked
 * bridge and a stand-in player store.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '@core/types';

// A stand-in for the player store: the real one starts the audio engine.
const player = vi.hoisted(() => ({
  toggle: vi.fn(),
  next: vi.fn(),
  previous: vi.fn(),
  seek: vi.fn(),
}));

vi.mock('@state/playerStore', async () => {
  const { create } = await import('zustand');
  return {
    usePlayer: create(() => ({ track: null as Track | null, status: 'idle' as string })),
    usePlayerPosition: create(() => ({ positionSec: 0, durationSec: 0 })),
    playerActions: player,
  };
});

vi.mock('@core/db/repositories/artwork', () => ({
  getArtwork: vi.fn(async () => ({ data: new Blob([new Uint8Array([1, 2, 3])]), thumb: null })),
}));

interface Call {
  method: string;
  options: Record<string, unknown>;
}

let calls: Call[];
let emit: ((event: unknown) => void) | null;
let dispose: () => void = () => undefined;

function installBridge(plugins: string[] = ['MediaPlayback']) {
  calls = [];
  emit = null;
  (globalThis as unknown as { window: unknown }).window = {
    Capacitor: {
      isNativePlatform: () => true,
      PluginHeaders: plugins.map((name) => ({ name })),
      nativePromise: async (_plugin: string, method: string, options: Record<string, unknown> = {}) => {
        calls.push({ method, options });
        return undefined;
      },
      addListener: (_plugin: string, _event: string, callback: (event: unknown) => void) => {
        emit = callback;
        return { remove: async () => undefined };
      },
    },
  };
}

function track(overrides: Partial<Track> = {}): Track {
  return {
    id: 't1',
    title: 'Song',
    artist: 'Artist',
    album: 'Album',
    artworkId: null,
    durationMs: 180_000,
    ...overrides,
  } as Track;
}

/** Let the serialised push chain settle. */
async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function start() {
  const stores = await import('@state/playerStore');
  // The mocked store outlives vi.resetModules, so it is put back to idle here
  // and each test's subscriptions are removed in afterEach.
  stores.usePlayer.setState({ track: null, status: 'idle' });
  stores.usePlayerPosition.setState({ positionSec: 0, durationSec: 0 });
  const module = await import('@app/nativePlayback');
  dispose = await module.initNativePlayback();
  await flush();
  return stores;
}

const updates = () => calls.filter((call) => call.method === 'update');

beforeEach(() => {
  vi.resetModules();
  installBridge();
});

afterEach(() => {
  dispose();
  dispose = () => undefined;
  vi.clearAllMocks();
  delete (globalThis as unknown as { window?: unknown }).window;
});

describe('native background playback', () => {
  it('does not start the service for a paused, restored session', async () => {
    const { usePlayer } = await start();
    usePlayer.setState({ track: track(), status: 'paused' });
    await flush();
    expect(updates()).toHaveLength(0);
  });

  it('starts on the first play and reports the track and position', async () => {
    const { usePlayer, usePlayerPosition } = await start();
    usePlayerPosition.setState({ positionSec: 12.5, durationSec: 200 });
    usePlayer.setState({ track: track(), status: 'playing' });
    await flush();

    const [first] = updates();
    expect(first?.options).toMatchObject({
      title: 'Song',
      artist: 'Artist',
      playing: true,
      positionMs: 12_500,
      durationMs: 200_000,
    });
    // The notification permission is asked for once, at that first play.
    expect(calls.filter((call) => call.method === 'requestPermissions')).toHaveLength(1);
  });

  it('keeps the service on when paused, and stops it when the queue empties', async () => {
    const { usePlayer } = await start();
    usePlayer.setState({ track: track(), status: 'playing' });
    await flush();
    usePlayer.setState({ status: 'paused' });
    await flush();
    expect(updates().at(-1)?.options.playing).toBe(false);

    usePlayer.setState({ track: null, status: 'idle' });
    await flush();
    expect(calls.at(-1)?.method).toBe('stop');
  });

  it('sends the cover once per artwork, not on every update', async () => {
    const { usePlayer } = await start();
    usePlayer.setState({ track: track({ artworkId: 'a1' }), status: 'playing' });
    await flush();
    usePlayer.setState({ status: 'paused' });
    await flush();

    const [withCover, withoutCover] = updates();
    expect(typeof withCover?.options.artwork).toBe('string');
    expect(withoutCover?.options.artwork).toBeUndefined();
    expect(withoutCover?.options.artworkKey).toBe('a1');
  });

  it('turns notification buttons into player actions', async () => {
    const { usePlayer } = await start();
    usePlayer.setState({ track: track(), status: 'playing' });
    await flush();

    emit?.({ action: 'play' }); // already playing: no toggle
    expect(player.toggle).not.toHaveBeenCalled();
    emit?.({ action: 'pause' });
    expect(player.toggle).toHaveBeenCalledTimes(1);
    emit?.({ action: 'next' });
    emit?.({ action: 'previous' });
    emit?.({ action: 'seekTo', positionMs: 30_000 });
    expect(player.next).toHaveBeenCalledTimes(1);
    expect(player.previous).toHaveBeenCalledTimes(1);
    expect(player.seek).toHaveBeenCalledWith(30);
  });

  it('does nothing in an APK built without the plugin', async () => {
    installBridge(['MusicLibrary']);
    const { usePlayer } = await start();
    usePlayer.setState({ track: track(), status: 'playing' });
    await flush();
    expect(calls).toHaveLength(0);
  });
});
