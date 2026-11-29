/**
 * Load a page's data, with the three states every page needs: loading, loaded,
 * and failed with a way to try again.
 *
 * Several pages used to `void query().then(set)` with no catch, so one failed
 * IndexedDB read left a spinner, or a misleading "No albums yet", on screen
 * for good. This is that pattern once, done properly:
 *
 * - a result for an outdated request (the sort changed, the library was
 *   rescanned) is dropped, never shown over a newer one;
 * - the previous data stays on screen while a reload runs, so a rescan does
 *   not flash the page back to a spinner;
 * - `retry()` runs the load again after a failure.
 */

import { useCallback, useEffect, useRef, useState, type DependencyList } from 'react';
import { createLogger, describeError } from '@core/logger';

const log = createLogger('ui:load');

export type LoadStatus = 'loading' | 'ready' | 'failed';

export interface LoadResult<T> {
  /** The latest successful result; kept while a reload runs. */
  data: T | undefined;
  /** 'loading' only until the first result; a reload keeps 'ready'. */
  status: LoadStatus;
  error: string | null;
  retry(): void;
}

export function useLoad<T>(load: () => Promise<T>, deps: DependencyList): LoadResult<T> {
  const [data, setData] = useState<T | undefined>(undefined);
  const [status, setStatus] = useState<LoadStatus>('loading');
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // The latest `load`, read inside the effect so callers need not memoise it.
  const loadRef = useRef(load);
  loadRef.current = load;
  const hasData = useRef(false);

  useEffect(() => {
    let cancelled = false;
    if (!hasData.current) setStatus('loading');
    loadRef.current().then(
      (result) => {
        if (cancelled) return;
        hasData.current = true;
        setData(result);
        setError(null);
        setStatus('ready');
      },
      (reason: unknown) => {
        if (cancelled) return;
        log.warn('load failed', reason);
        setError(describeError(reason));
        setStatus('failed');
      },
    );
    return () => {
      cancelled = true;
    };
    // `deps` is the caller's dependency list, as for useEffect itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, attempt]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  return { data, status, error, retry };
}
