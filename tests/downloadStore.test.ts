/**
 * Online downloads (src/features/search/downloadStore.ts): one at a time,
 * surviving a flaky status check, and failing only on a real failure.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  startOnlineDownload: vi.fn(),
  getOnlineDownloadStatus: vi.fn(),
  getOnlineDownloadFile: vi.fn(),
}));
const library = vi.hoisted(() => ({ importDownloadedFile: vi.fn() }));
const toast = vi.hoisted(() => vi.fn());

vi.mock('@features/search/onlineDownloader', () => api);
vi.mock('@state/libraryStore', () => ({ useLibrary: { getState: () => library } }));
vi.mock('@state/uiStore', () => ({ toast }));

const song = { id: 's1', title: 'Song', url: 'https://www.youtube.com/watch?v=abc' };

async function load() {
  const { useDownloads } = await import('@features/search/downloadStore');
  useDownloads.setState({ active: null });
  return useDownloads;
}

beforeEach(() => {
  vi.useFakeTimers();
  api.startOnlineDownload.mockResolvedValue({ jobId: 'j1' });
  api.getOnlineDownloadFile.mockResolvedValue(new File([new Uint8Array([1])], 'Song.mp3'));
  library.importDownloadedFile.mockResolvedValue({ added: true });
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('online downloads', () => {
  it('ignores a second download while one is running', async () => {
    const store = await load();
    api.getOnlineDownloadStatus.mockResolvedValue({ status: 'complete', progress: 100 });
    const first = store.getState().start(song, { lyrics: true });
    const second = store.getState().start({ ...song, id: 's2' }, { lyrics: true });
    await vi.runAllTimersAsync();
    await Promise.all([first, second]);
    expect(api.startOnlineDownload).toHaveBeenCalledTimes(1);
    expect(store.getState().active).toBeNull();
  });

  it('rides out a few failed status checks', async () => {
    const store = await load();
    api.getOnlineDownloadStatus
      .mockRejectedValueOnce(new Error('network'))
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ status: 'downloading', progress: 40 })
      .mockResolvedValue({ status: 'complete', progress: 100, lyrics: 'synced', title: 'Song' });
    const running = store.getState().start(song, { lyrics: true });
    await vi.runAllTimersAsync();
    await running;
    expect(library.importDownloadedFile).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith('Added “Song” with synced lyrics.', { kind: 'success' });
  });

  it('fails after repeated status failures, and frees the slot', async () => {
    const store = await load();
    api.getOnlineDownloadStatus.mockRejectedValue(new Error('PC unreachable'));
    const running = store.getState().start(song, { lyrics: false });
    await vi.runAllTimersAsync();
    await running;
    expect(library.importDownloadedFile).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith('PC unreachable', { kind: 'error' });
    expect(store.getState().active).toBeNull();
  });

  it('reports a job the server marks as failed', async () => {
    const store = await load();
    api.getOnlineDownloadStatus.mockResolvedValue({ status: 'error', progress: 0, error: 'Video unavailable' });
    const running = store.getState().start(song, { lyrics: false });
    await vi.runAllTimersAsync();
    await running;
    expect(toast).toHaveBeenCalledWith('Video unavailable', { kind: 'error' });
  });
});
