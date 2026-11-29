import { Download, Loader2 } from 'lucide-react';

import { type OnlineSong } from './onlineDownloader';
import { useDownloads } from './downloadStore';

import { useSettings } from '@state/settingsStore';
import { Button } from '@ui/primitives';

interface Props {
  results: OnlineSong[];
}

export function OnlineResults({ results }: Props) {
  const wantLyrics = useSettings((state) => state.onlineLyrics);
  // In a store, not this component: Search remounts this list on every
  // keystroke, which used to drop the progress and allow a second download.
  const active = useDownloads((state) => state.active);
  const start = useDownloads((state) => state.start);
  const downloading = active?.songId ?? null;
  const progress = active?.progress ?? 0;

  const handleDownload = (song: OnlineSong) => start(song, { lyrics: wantLyrics });

  if (results.length === 0) {
    return null;
  }

  return (
    <section className="mt-6">
      <div className="mb-3">
        <h2 className="text-sm font-semibold text-text">Online results</h2>

        <p className="mt-1 text-2xs text-subtle">
          Found online because this song isn't in your MusiX library.
        </p>
      </div>

      <div className="space-y-2">
        {results.map((song) => {
          const isDownloading = downloading === song.id;

          return (
            <div
              key={song.id}
              className="flex items-center gap-3 rounded-xl border border-line bg-surface p-3"
            >
              {song.thumbnail ? (
                <img
                  src={song.thumbnail}
                  alt=""
                  className="h-14 w-14 shrink-0 rounded-lg object-cover"
                />
              ) : (
                <div className="h-14 w-14 shrink-0 rounded-lg bg-surface-hover" />
              )}

              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-text">
                  {song.title}
                </p>

                <p className="truncate text-2xs text-muted">
                  {song.artist || song.channel || 'Unknown artist'}
                </p>

                <p className="truncate text-2xs text-subtle">
                  {song.album ? (
                    <>
                      {song.album}
                      {song.year ? ` · ${song.year}` : ''}
                    </>
                  ) : (
                    // Says why this one will import as an untagged track,
                    // rather than letting it look the same as a tagged result.
                    <span className="text-warn">
                      No album or artist tags — imports with just a title
                    </span>
                  )}
                </p>
              </div>

              <Button
                size="sm"
                variant="secondary"
                disabled={downloading !== null}
                onClick={() => void handleDownload(song)}
              >
                {isDownloading ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    {Math.round(progress)}%
                  </>
                ) : (
                  <>
                    <Download className="h-3.5 w-3.5" />
                    Download
                  </>
                )}
              </Button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
