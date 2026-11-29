/**
 * Client for the optional local stem-separation service (spec §18, §19).
 *
 * This is the one part of MusiX that cannot run in the browser. Demucs is a
 * ~2 GB PyTorch model; separating a four-minute track is minutes of CPU work.
 * So it runs as a small FastAPI service on the user's own machine, and MusiX
 * treats it as strictly optional:
 *
 *  - nothing here runs unless the user explicitly asks for a separation (§4:
 *    "AI audio separation must NEVER run automatically");
 *  - the whole app works with the service absent, and says so plainly;
 *  - the service is local-only — audio never leaves the machine (§32).
 *
 * The contract below is the one `backend/main.py` implements. The previous
 * version of both sides disagreed about it, which is why nothing worked: the
 * server unpacked a two-tuple from a function returning a five-key dict, and
 * the download route knew only two of the five stems the player asked for.
 */

import { createLogger, describeError } from '../logger';
import { apiHeaders, apiMediaUrl, apiUrl } from '../net/apiBase';

const log = createLogger('studio');

/** The stems `htdemucs_6s` produces. The default model gives the first four. */
export const STEM_NAMES = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'] as const;
export type StemName = (typeof STEM_NAMES)[number];

/** What a one-click separation (no stem picker shown) asks for. */
export const DEFAULT_STEMS: StemName[] = ['vocals', 'drums', 'bass', 'other'];

/** The label a track is submitted under — also how a prior job for it is recognised. */
export function trackDisplayName(track: { artist: string; title: string }): string {
  return `${track.artist} - ${track.title}`;
}

export type JobStatus = 'queued' | 'downloading' | 'converting' | 'separating' | 'complete' | 'failed';

export interface StemInfo {
  name: StemName;
  url: string;
  sizeBytes: number;
}

export interface JobState {
  jobId: string;
  status: JobStatus;
  /** 0–100. Real progress, reported by the service as it works. */
  progress: number;
  stage: string;
  sourceName: string;
  stems: StemInfo[];
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

export class StudioUnavailableError extends Error {
  constructor() {
    super('The audio studio service is not running.');
    this.name = 'StudioUnavailableError';
  }
}

/**
 * How long a request may take before the service counts as unreachable. With
 * no limit, a PC that went to sleep mid-job left Cancel looking dead, and every
 * Studio button disabled, until the browser's own timeout minutes later.
 */
const REQUEST_TIMEOUT_MS = 15_000;
const PROBE_TIMEOUT_MS = 5_000;

async function call<T>(
  path: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<T> {
  const { timeoutMs = REQUEST_TIMEOUT_MS, signal, ...rest } = init;
  // One signal for both the caller's cancel and the timeout.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });

  let response: Response;
  try {
    // Resolved per call: the server can be changed in Settings at any time.
    response = await fetch(apiUrl(path), {
      ...rest,
      signal: controller.signal,
      headers: apiHeaders(rest.headers as Record<string, string> | undefined),
    });
  } catch (error) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    // A network failure here means the local service is not running, which is
    // the normal case, not an error worth shouting about.
    log.debug(`studio service unreachable: ${describeError(error)}`);
    throw new StudioUnavailableError();
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }

  if (!response.ok) {
    let message = `${response.status} ${response.statusText}`;
    try {
      const body = (await response.json()) as { detail?: string };
      if (body.detail) message = body.detail;
    } catch {
      // Not JSON; the status line is the best available message.
    }
    throw new Error(message);
  }

  return (await response.json()) as T;
}

export interface ServiceInfo {
  status: 'ok';
  model: string;
  device: 'cpu' | 'cuda';
  /** Whether the model weights have been downloaded yet. */
  modelReady: boolean;
  maxUploadBytes: number;
  availableStems: StemName[];
}

/** Is the local service running? Used to decide what the Studio page shows. */
export async function probeService(): Promise<ServiceInfo | null> {
  try {
    return await call<ServiceInfo>('/health', { timeoutMs: PROBE_TIMEOUT_MS });
  } catch {
    return null;
  }
}

export interface SeparateOptions {
  /** Which stems to produce. Fewer is faster. */
  stems: StemName[];
  /**
   * Human-readable label for the job, e.g. "Radiohead - Kid A".
   *
   * Separate from `filename` on purpose: the server reads the *filename* to
   * decide which decoder to use, so it must keep its extension. Passing a
   * prettified name as the filename is what made every upload fail with
   * "this file type is not supported".
   */
  displayName?: string;
  signal?: AbortSignal;
  onUploadProgress?(fraction: number): void;
}

/**
 * Submit a file for separation.
 *
 * `XMLHttpRequest` rather than `fetch`, purely because it reports upload
 * progress — a 60 MB FLAC over localhost is quick, but silence during an upload
 * reads as a hang.
 *
 * @param filename The real filename, **including its extension**. For a nicer
 *   label in the UI use `options.displayName`.
 */
export interface SubmitResult {
  jobId: string;
  /** True when this reused a previous job for the same audio instead of re-separating it. */
  reused: boolean;
}

export function submitFile(
  file: Blob,
  filename: string,
  options: SeparateOptions,
): Promise<SubmitResult> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    // `filename` must keep its extension — the server picks its decoder from it.
    form.append('file', file, filename);
    form.append('stems', options.stems.join(','));
    if (options.displayName) form.append('name', options.displayName);

    const request = new XMLHttpRequest();
    request.open('POST', apiUrl('/jobs'));
    for (const [name, value] of Object.entries(apiHeaders())) {
      request.setRequestHeader(name, value);
    }

    request.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable) options.onUploadProgress?.(event.loaded / event.total);
    });

    request.addEventListener('load', () => {
      if (request.status >= 200 && request.status < 300) {
        try {
          const body = JSON.parse(request.responseText) as { jobId: string; reused?: boolean };
          resolve({ jobId: body.jobId, reused: body.reused ?? false });
        } catch {
          reject(new Error('The studio service returned an unreadable response.'));
        }
        return;
      }
      let message = `Upload failed (${request.status})`;
      try {
        const body = JSON.parse(request.responseText) as { detail?: string };
        if (body.detail) message = body.detail;
      } catch {
        // Keep the status message.
      }
      reject(new Error(message));
    });

    request.addEventListener('error', () => reject(new StudioUnavailableError()));
    request.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));

    options.signal?.addEventListener('abort', () => request.abort(), { once: true });
    request.send(form);
  });
}

export function getJob(jobId: string, signal?: AbortSignal): Promise<JobState> {
  return call<JobState>(`/jobs/${jobId}`, { signal });
}

export function listJobs(): Promise<JobState[]> {
  return call<JobState[]>('/jobs');
}

export function cancelJob(jobId: string): Promise<{ cancelled: boolean }> {
  return call<{ cancelled: boolean }>(`/jobs/${jobId}`, { method: 'DELETE' });
}

/**
 * Poll until the job finishes.
 *
 * Polling rather than a WebSocket because the job takes minutes and one request
 * every 1.5 s is cheaper than holding a socket open — and it recovers by itself
 * if the service restarts mid-job.
 */
export async function waitForJob(
  jobId: string,
  onUpdate: (state: JobState) => void,
  signal?: AbortSignal,
): Promise<JobState> {
  for (;;) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    const state = await getJob(jobId, signal);
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    onUpdate(state);
    if (state.status === 'complete' || state.status === 'failed') return state;

    await new Promise<void>((resolve, reject) => {
      // The listener is removed once the timer fires; otherwise every poll
      // would leave one more behind on a long-lived signal.
      const onAbort = () => {
        clearTimeout(timer);
        reject(new DOMException('Aborted', 'AbortError'));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, 1500);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }
}

/**
 * URL for a produced stem, for playback and download. Used as an `<audio>` src
 * and a link, neither of which can send headers, so it carries the token.
 */
export function stemUrl(jobId: string, stem: StemName): string {
  return apiMediaUrl(`/jobs/${jobId}/stems/${stem}`);
}

/**
 * Download one stem into memory.
 *
 * For a backend on another origin (see `apiIsCrossOrigin`): the mixer plays
 * the result from a `blob:` URL, which is same-origin and so works with Web
 * Audio and with no mixed-content rules in the way.
 */
export async function fetchStem(jobId: string, stem: StemName, signal?: AbortSignal): Promise<Blob> {
  const response = await fetch(apiUrl(`/jobs/${jobId}/stems/${stem}`), {
    headers: apiHeaders(),
    signal,
  });
  if (!response.ok) throw new Error(`Could not download the ${stem} stem (${response.status}).`);
  return response.blob();
}
