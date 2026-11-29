/**
 * A stem save that fails partway (core/studio/savedStems.ts) must not leave a
 * mix of old and new files behind a record that still describes the old set.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JobState } from '@core/studio/client';
import type { SavedStems } from '@core/studio/savedStems';

const settings = vi.hoisted(() => new Map<string, unknown>());
const files = vi.hoisted(() => ({
  available: vi.fn(() => true),
  download: vi.fn(),
  remove: vi.fn(async () => undefined),
  playableUrl: vi.fn((path: string) => path),
}));

vi.mock('@core/db/repositories/settings', () => ({
  getSetting: async (key: string) => settings.get(key),
  setSetting: async (key: string, value: unknown) => void settings.set(key, value),
  deleteSetting: async (key: string) => void settings.delete(key),
}));
vi.mock('@core/platform/stemFiles', () => ({ stemFiles: files }));

const job = {
  jobId: 'job-2',
  status: 'complete',
  sourceName: 'Artist - Song',
  stems: [
    { name: 'vocals', sizeBytes: 1 },
    { name: 'drums', sizeBytes: 2 },
  ],
} as unknown as JobState;

const previous: SavedStems = {
  trackId: 't1',
  jobId: 'job-1',
  sourceName: 'Artist - Song',
  folder: 'Artist - Song',
  stems: [
    { name: 'vocals', path: '/Music/MusiX/Stems/Artist - Song/vocals.mp3', sizeBytes: 1 },
    { name: 'drums', path: '/Music/MusiX/Stems/Artist - Song/drums.mp3', sizeBytes: 2 },
  ],
  savedAt: 1,
};

beforeEach(() => {
  settings.clear();
  vi.clearAllMocks();
});

describe('a stem save that fails partway', () => {
  it('removes what it wrote, and the earlier save it partly overwrote', async () => {
    settings.set('savedStems:t1', previous);
    files.download
      .mockResolvedValueOnce('/Music/MusiX/Stems/Artist - Song/vocals.mp3')
      .mockRejectedValueOnce(new Error('connection lost'));
    const { saveStems, getSavedStems } = await import('@core/studio/savedStems');

    await expect(saveStems('t1', job)).rejects.toThrow('connection lost');
    expect(files.remove).toHaveBeenCalledWith(['/Music/MusiX/Stems/Artist - Song/vocals.mp3']);
    expect(files.remove).toHaveBeenCalledWith(previous.stems.map((stem) => stem.path));
    expect(await getSavedStems('t1')).toBeNull();
  });

  it('leaves an earlier save alone when nothing of it was touched', async () => {
    settings.set('savedStems:t1', { ...previous, folder: 'Old', stems: [
      { name: 'vocals', path: '/Music/MusiX/Stems/Old/vocals.mp3', sizeBytes: 1 },
    ] });
    files.download.mockRejectedValueOnce(new Error('connection lost'));
    const { saveStems, getSavedStems } = await import('@core/studio/savedStems');

    await expect(saveStems('t1', job)).rejects.toThrow('connection lost');
    expect((await getSavedStems('t1'))?.folder).toBe('Old');
  });
});
