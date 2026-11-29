/**
 * Online downloads in progress, kept outside any component.
 *
 * The download loop used to live in OnlineResults' own state. Search empties
 * the online results on every keystroke, which unmounted that component: the
 * progress vanished, the loop kept running against nothing, and the fresh
 * list let the same song be downloaded a second time. Here a download
 * survives whatever the search page does, and the list only displays it.
 */

import { create } from 'zustand';
import { useLibrary } from '@state/libraryStore';
import { toast } from '@state/uiStore';
import {
  getOnlineDownloadFile,
  getOnlineDownloadStatus,
  startOnlineDownload,
  type DownloadJob,
  type OnlineSong,
} from './onlineDownloader';

const POLL_MS = 1000;
/**
 * A status check can fail on its own (Wi-Fi blip, the PC busy); the job on
 * the server carries on regardless. Only this many failures in a row count
 * as the download failing.
 */
const MAX_POLL_FAILURES = 5;

export interface ActiveDownload {
  songId: string;
  /** 0–100. */
  progress: number;
}

interface DownloadState {
  /** The one download running, if any: one at a time, as the server expects. */
  active: ActiveDownload | null;
  start(song: OnlineSong, options: { lyrics: boolean }): Promise<void>;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const useDownloads = create<DownloadState>()((set, get) => ({
  active: null,

  async start(song, { lyrics }) {
    if (get().active) return;
    set({ active: { songId: song.id, progress: 0 } });

    try {
      const { jobId } = await startOnlineDownload(song.url, { lyrics });

      let status: DownloadJob | null = null;
      let failures = 0;
      while (status?.status !== 'complete') {
        if (status) await sleep(POLL_MS);
        try {
          status = await getOnlineDownloadStatus(jobId);
          failures = 0;
        } catch (error) {
          failures += 1;
          if (failures >= MAX_POLL_FAILURES) throw error;
          continue;
        }
        if (status.status === 'error') throw new Error(status.error || 'Download failed.');
        set({ active: { songId: song.id, progress: status.progress ?? 0 } });
      }
      set({ active: { songId: song.id, progress: 100 } });

      // Copied into the library exactly as an imported file would be, so it
      // shows up and plays right away, in the shared "Downloads" source.
      const file = await getOnlineDownloadFile(jobId);
      const result = await useLibrary.getState().importDownloadedFile(file);
      if (!result.added) {
        throw new Error(result.message || 'Could not add the download to your library.');
      }

      const title = status.title ?? song.title;
      toast(
        status.lyrics === 'synced'
          ? `Added “${title}” with synced lyrics.`
          : status.lyrics === 'plain'
            ? `Added “${title}” with lyrics.`
            : `Added “${title}” to your library.`,
        { kind: 'success' },
      );
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Download failed.', { kind: 'error' });
    } finally {
      set({ active: null });
    }
  },
}));
