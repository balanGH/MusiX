/**
 * Now Playing (spec §28).
 *
 * A full-screen overlay rather than a route, so opening it never unmounts the
 * page underneath and closing it returns you exactly where you were.
 *
 * The background is derived from the artwork's dominant colour — sampled once
 * at scan time, so this costs a database read, not an image analysis.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ChevronDown,
  ChevronUp,
  Heart,
  ListMusic,
  ListPlus,
  Mic2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Scissors,
  Search as SearchIcon,
  Smartphone,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { getLyrics } from '@core/db/repositories/lyrics';
import { fetchAndStoreLyrics } from '@core/lyrics/online';
import { useBackendFeatures } from '@core/net/serverStatus';
import { openTrackFile } from '@core/platform';
import {
  DEFAULT_STEMS,
  listJobs,
  probeService,
  submitFile,
  trackDisplayName,
  waitForJob,
  type JobState,
} from '@core/studio/client';
import {
  canSaveStems,
  getSavedStems,
  jobFromSavedStems,
  removeSavedStems,
  saveStems,
  savedStemSources,
  type SavedStems,
} from '@core/studio/savedStems';
import { formatBytes, formatDuration, formatQuality } from '@core/utils';
import { useArtwork } from '@state/artworkCache';
import { playerActions, usePlayer, usePlayerPosition } from '@state/playerStore';
import { useSettings } from '@state/settingsStore';
import { useUi } from '@state/uiStore';
import type { Lyrics, Track } from '@core/types';
import { Artwork } from '@ui/Artwork';
import { swipeDownHandlers } from '@ui/touch';
import { StemMixer } from '@features/studio/StemMixer';
import { Button, Chip, IconButton, Slider, Spinner, cx } from '@ui/primitives';
import { LyricsView } from './LyricsView';

type StemStatus =
  | { kind: 'idle' }
  | { kind: 'unavailable' }
  | { kind: 'none' }
  | { kind: 'ready'; job: JobState; saved: SavedStems | null }
  | { kind: 'processing'; progress: number; stage: string };

export function NowPlaying() {
  const open = useUi((state) => state.nowPlayingOpen);
  const setOpen = useUi((state) => state.setNowPlaying);
  const setQueueOpen = useUi((state) => state.setQueueOpen);
  const openAddToPlaylist = useUi((state) => state.openAddToPlaylist);
  const track = usePlayer((state) => state.track);
  const status = usePlayer((state) => state.status);
  const shuffle = usePlayer((state) => state.queue.shuffle);
  const repeat = usePlayer((state) => state.queue.repeat);
  const toast = useUi((state) => state.toast);
  const confirm = useUi((state) => state.requestConfirm);
  const onlineLyricsEnabled = useSettings((state) => state.onlineLyrics);
  const navigate = useNavigate();
  const backendVisible = useBackendFeatures().visible;

  // Lyrics and the online lookup are both keyed to the track they belong to.
  // An online lookup can outlive its track (Next, or an auto-advance, while it
  // is in flight); keyed like this its result can never be shown on the
  // track that happens to be playing when it lands.
  const [lyricsEntry, setLyricsEntry] = useState<{ trackId: string; lyrics: Lyrics } | null>(null);
  const [showLyrics, setShowLyrics] = useState(false);
  const [findingLyricsFor, setFindingLyricsFor] = useState<string | null>(null);
  const lyrics = lyricsEntry && lyricsEntry.trackId === track?.id ? lyricsEntry.lyrics : null;
  const findingLyrics = findingLyricsFor !== null && findingLyricsFor === track?.id;
  const currentTrackId = useRef<string | null>(null);
  currentTrackId.current = track?.id ?? null;
  const [stemStatus, setStemStatus] = useState<StemStatus>({ kind: 'idle' });
  const [mixerOpen, setMixerOpen] = useState(false);
  /** Bumped to look the stems up again, e.g. after removing them from the phone. */
  const [stemRefresh, setStemRefresh] = useState(0);
  // Memoised: the mixer rebuilds its whole audio graph when `sources` changes.
  const savedSources = useMemo(
    () =>
      stemStatus.kind === 'ready' && stemStatus.saved
        ? savedStemSources(stemStatus.saved)
        : undefined,
    [stemStatus],
  );
  // What the open mixer plays, fixed for as long as it stays open. "Save to
  // phone" mid-mix swaps the job for the saved copy, and handing that to the
  // mixer rebuilt its whole audio graph: playback stopped and went back to
  // 0:00 the moment the save finished. The saved copy is used next time.
  const mixerInput = useRef<{ job: JobState; sources?: Partial<Record<string, string>> } | null>(null);
  if (!mixerOpen || stemStatus.kind !== 'ready') mixerInput.current = null;
  else if (!mixerInput.current) mixerInput.current = { job: stemStatus.job, sources: savedSources };
  const { dominant } = useArtwork(track?.artworkId ?? null, false);
  // Pull the sheet down to close it on a phone. The handlers sit on the
  // header and the artwork, the two parts that never scroll.
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), [setOpen]);
  const swipe = useMemo(() => swipeDownHandlers(rootRef, close, scrollRef), [close]);

  // Has this track already been split into stems? Checked against the local
  // studio service's job list, not run speculatively (spec §4) — separation
  // only ever starts when "Split into stems" below is pressed. In the Android
  // app with no PC server connected there is nothing to ask, so no request.
  useEffect(() => {
    setMixerOpen(false);
    if (!open || !track) return;
    let cancelled = false;
    setStemStatus({ kind: 'idle' });
    void (async () => {
      // Stems saved on this phone come first: they play with the PC off.
      const saved = await getSavedStems(track.id).catch(() => null);
      if (cancelled) return;
      if (saved) {
        setStemStatus({ kind: 'ready', job: jobFromSavedStems(saved), saved });
        return;
      }
      if (!backendVisible) {
        setStemStatus({ kind: 'unavailable' });
        return;
      }
      const service = await probeService();
      if (cancelled) return;
      if (!service) {
        setStemStatus({ kind: 'unavailable' });
        return;
      }
      const jobs = await listJobs().catch(() => []);
      if (cancelled) return;
      const label = trackDisplayName(track);
      const match = jobs.find((job) => job.status === 'complete' && job.sourceName === label);
      setStemStatus(match ? { kind: 'ready', job: match, saved: null } : { kind: 'none' });
    })();
    return () => {
      cancelled = true;
    };
  }, [open, track, backendVisible, stemRefresh]);

  /** Copy a finished job's stems to the phone, showing progress in the stem row. */
  const saveToPhone = useCallback(
    async (target: Track, job: JobState): Promise<SavedStems | null> => {
      try {
        return await saveStems(target.id, job, (done, total) =>
          setStemStatus({
            kind: 'processing',
            progress: total > 0 ? (done / total) * 100 : 100,
            stage: `Saving to this phone, ${done} of ${total}`,
          }),
        );
      } catch (error) {
        toast(
          `Couldn’t save the stems to this phone: ${error instanceof Error ? error.message : String(error)}`,
          { kind: 'warn' },
        );
        return null;
      }
    },
    [toast],
  );

  const removeFromPhone = useCallback(
    async (target: Track, saved: SavedStems) => {
      const ok = await confirm({
        title: 'Remove the stems from this phone?',
        body: 'The saved files are deleted from this phone. The copy on your PC is not touched, so you can save them again while it is connected.',
        preview: [`Music/MusiX/Stems/${saved.folder}`],
        confirmLabel: 'Remove',
        destructive: true,
      });
      if (!ok) return;
      try {
        await removeSavedStems(target.id);
        setMixerOpen(false);
        toast('Removed the stems from this phone.', { kind: 'success' });
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error), { kind: 'error' });
      } finally {
        setStemRefresh((value) => value + 1);
      }
    },
    [confirm, toast],
  );

  const processStems = useCallback(
    async (target: Track) => {
      setStemStatus({ kind: 'processing', progress: 0, stage: 'Opening file' });
      try {
        const file = await openTrackFile(target);
        if (!file) {
          toast(`“${target.title}” could not be opened. The folder may need reconnecting.`, {
            kind: 'error',
          });
          setStemStatus({ kind: 'none' });
          return;
        }

        // Shown live, with the speed: over Wi-Fi to a PC the upload can be the
        // slow part, and "Opening file 0%" for the whole of it read as a hang.
        const startedAt = performance.now();
        setStemStatus({ kind: 'processing', progress: 0, stage: 'Uploading' });
        const { jobId } = await submitFile(file, target.filename, {
          stems: DEFAULT_STEMS,
          displayName: trackDisplayName(target),
          onUploadProgress: (fraction) => {
            const sent = fraction * file.size;
            const seconds = (performance.now() - startedAt) / 1000;
            const speed = seconds >= 1 ? ` · ${formatBytes(sent / seconds)}/s` : '';
            setStemStatus({
              kind: 'processing',
              progress: fraction * 100,
              stage: `Uploading ${formatBytes(sent)} of ${formatBytes(file.size)}${speed}`,
            });
          },
        });
        const finished = await waitForJob(jobId, (state) =>
          setStemStatus({ kind: 'processing', progress: state.progress, stage: state.stage }),
        );

        if (finished.status === 'complete') {
          // Kept on the PC by the service, and copied to the phone too, so the
          // mix still plays when the PC is off.
          const saved = canSaveStems() ? await saveToPhone(target, finished) : null;
          setStemStatus({ kind: 'ready', job: saved ? jobFromSavedStems(saved) : finished, saved });
          setMixerOpen(true);
          toast(`Separated “${target.title}” into ${finished.stems.length} stems.`, {
            kind: 'success',
          });
        } else {
          setStemStatus({ kind: 'none' });
          toast(`Separation failed: ${finished.error ?? 'unknown error'}`, { kind: 'error' });
        }
      } catch (error) {
        setStemStatus({ kind: 'none' });
        toast(error instanceof Error ? error.message : String(error), { kind: 'error' });
      }
    },
    [toast, saveToPhone],
  );

  const toggleMixer = useCallback(() => {
    setMixerOpen((current) => {
      const next = !current;
      // Opening the mixer starts its own playback; pause the main player so
      // the original mix and the stem mix don't sound at once.
      if (next && status === 'playing') void playerActions.toggle();
      return next;
    });
  }, [status]);

  // Lyrics are fetched only while the panel is open and only for tracks that
  // have them — no speculative reads (spec §4).
  useEffect(() => {
    if (!open || !track?.hasLyrics) {
      // Keep lyrics just fetched online for this track (the store's copy may
      // still say `hasLyrics: false`); drop anything for another track.
      setLyricsEntry((current) => (current && current.trackId === track?.id ? current : null));
      return;
    }
    let cancelled = false;
    const trackId = track.id;
    void getLyrics(trackId).then((found) => {
      if (!cancelled) setLyricsEntry(found ? { trackId, lyrics: found } : null);
    });
    return () => {
      cancelled = true;
    };
  }, [open, track?.id, track?.hasLyrics]);

  /**
   * Look this track up on the lyrics service.
   *
   * Only ever reached from a click, and only when the user has left online
   * lyrics on (spec §32). Everything already in the file works offline.
   */
  const findLyricsNow = useCallback(async () => {
    if (!track) return;
    const trackId = track.id;
    setFindingLyricsFor(trackId);
    try {
      const found = await fetchAndStoreLyrics(track);
      if (!found) {
        toast(`No lyrics found for “${track.title}”.`, { kind: 'warn' });
        return;
      }
      // Saved to the database for its own track either way; only shown if
      // that track is still the one on screen.
      if (currentTrackId.current === trackId) {
        setLyricsEntry({ trackId, lyrics: found });
        setShowLyrics(true);
        toast(found.kind === 'lrc' ? 'Found synced lyrics.' : 'Found lyrics.', { kind: 'success' });
      } else {
        toast(`Found lyrics for “${track.title}”.`, { kind: 'success' });
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Lyrics lookup failed.', { kind: 'error' });
    } finally {
      setFindingLyricsFor((current) => (current === trackId ? null : current));
    }
  }, [track, toast]);

  if (!open || !track) return null;

  const playing = status === 'playing';
  const backdrop = dominant ?? '90 90 110';
  // `lyrics` covers the case where they were just fetched: the player store's
  // copy of the track still says `hasLyrics: false` until it refreshes.
  const hasLyrics = track.hasLyrics || lyrics !== null;
  const canFindLyrics = onlineLyricsEnabled;

  return (
    <div
      ref={rootRef}
      // `mx-safe-inset`: fixed, so it escapes the body's safe-area padding.
      className="mx-safe-inset fixed inset-0 z-[55] flex flex-col animate-fade-in"
      style={{
        // Two stops of the artwork colour over the app background: enough to
        // feel like the album, never enough to hurt text contrast.
        background: `linear-gradient(180deg, rgb(${backdrop} / 0.45), rgb(var(--mx-bg)) 55%)`,
        backgroundColor: 'rgb(var(--mx-bg))',
      }}
    >
      <header className="flex h-14 shrink-0 items-center justify-between px-4" {...swipe}>
        <IconButton label="Close now playing" size={36} onClick={() => setOpen(false)}>
          <ChevronDown className="h-5 w-5" />
        </IconButton>
        <span className="text-2xs font-semibold uppercase tracking-wider text-muted">
          Now playing
        </span>
        <IconButton
          label="Show the queue"
          size={36}
          onClick={() => {
            setOpen(false);
            setQueueOpen(true);
          }}
        >
          <ListMusic className="h-5 w-5" />
        </IconButton>
      </header>

      <div
        ref={scrollRef}
        className="mx-scroll flex flex-1 flex-col items-center gap-6 px-6 pb-8 lg:flex-row lg:items-center lg:justify-center lg:gap-12"
      >
        {/* Artwork */}
        <div className="flex w-full max-w-sm shrink-0 flex-col items-center lg:max-w-md" {...swipe}>
          <Artwork
            artworkId={track.artworkId}
            name={track.album}
            full
            rounded="lg"
            className="aspect-square w-full shadow-pop"
          />
        </div>

        {/* Details and controls */}
        <div className="flex w-full max-w-lg flex-col">
          {showLyrics && lyrics ? (
            <LyricsView lyrics={lyrics} />
          ) : (
            <>
              <h1 className="text-2xl font-semibold leading-tight tracking-tight text-text">
                {track.title}
              </h1>
              {/* One link per credited artist — `track.artist` is just the
                  joined display string, so a single button here would send
                  every artist's name to whichever one happens to be first. */}
              <div className="mt-1 flex flex-wrap gap-x-1 self-start text-base text-muted">
                {track.artists.map((name, index) => {
                  const artistId = track.artistIds[index];
                  return (
                    <span key={index} className="contents">
                      {index > 0 && <span aria-hidden="true">/</span>}
                      {artistId ? (
                        <button
                          type="button"
                          onClick={() => {
                            setOpen(false);
                            navigate(`/artists/${artistId}`);
                          }}
                          className="hover:text-text hover:underline"
                        >
                          {name}
                        </button>
                      ) : (
                        name
                      )}
                    </span>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  navigate(`/albums/${track.albumId}`);
                }}
                className="mt-0.5 self-start text-sm text-subtle hover:text-text hover:underline"
              >
                {track.album}
                {track.year ? ` · ${track.year}` : ''}
              </button>

              <div className="mt-3 flex flex-wrap items-center gap-1.5">
                <Chip tone={track.lossless ? 'accent' : 'neutral'}>{track.format}</Chip>
                <span className="text-2xs text-subtle">{formatQuality(track)}</span>
              </div>

              <StemStatusRow
                status={stemStatus}
                mixerOpen={mixerOpen}
                onProcess={() => void processStems(track)}
                onToggleMixer={toggleMixer}
                canSave={canSaveStems() && backendVisible}
                onSave={(job) =>
                  void saveToPhone(track, job).then((saved) =>
                    setStemStatus({
                      kind: 'ready',
                      job: saved ? jobFromSavedStems(saved) : job,
                      saved,
                    }),
                  )
                }
                onRemove={(saved) => void removeFromPhone(track, saved)}
              />
            </>
          )}

          {stemStatus.kind === 'ready' && mixerOpen ? (
            // The mixer has its own seek bar and is the "playing line" while it's
            // open — the main track is paused, so showing both would be two seek
            // bars for one thing playing.
            <div className="mt-4 max-h-[45vh] overflow-y-auto">
              <StemMixer
                job={mixerInput.current?.job ?? stemStatus.job}
                sources={mixerInput.current ? mixerInput.current.sources : savedSources}
              />
            </div>
          ) : (
            <NowPlayingSeek durationMs={track.durationMs} />
          )}

          {/* Transport.
              Hidden while the mixer is open: it already renders its own
              complete Play/Pause and seek bar for the stems, and showing this
              row as well meant two play buttons on screen for what is, from
              the exclusivity guard's point of view, one audio source at a
              time — pressing either was liable to silently stop the other. */}
          {!mixerOpen && (
            <div className="mt-4 flex items-center justify-center gap-3">
              <IconButton
                label={shuffle ? 'Turn shuffle off' : 'Turn shuffle on'}
                size={40}
                active={shuffle}
                onClick={playerActions.toggleShuffle}
              >
                <Shuffle className="h-[18px] w-[18px]" />
              </IconButton>
              <IconButton label="Previous track" size={46} onClick={() => void playerActions.previous()}>
                <SkipBack className="h-6 w-6 fill-current" />
              </IconButton>
              <IconButton
                label={playing ? 'Pause' : 'Play'}
                size={62}
                variant="accent"
                onClick={() => void playerActions.toggle()}
              >
                {playing ? (
                  <Pause className="h-7 w-7 fill-current" />
                ) : (
                  <Play className="ml-1 h-7 w-7 fill-current" />
                )}
              </IconButton>
              <IconButton label="Next track" size={46} onClick={() => void playerActions.next()}>
                <SkipForward className="h-6 w-6 fill-current" />
              </IconButton>
              <IconButton
                label={repeat === 'off' ? 'Turn repeat on' : repeat === 'all' ? 'Repeat one' : 'Repeat off'}
                size={40}
                active={repeat !== 'off'}
                onClick={playerActions.cycleRepeat}
              >
                {repeat === 'one' ? (
                  <Repeat1 className="h-[18px] w-[18px]" />
                ) : (
                  <Repeat className="h-[18px] w-[18px]" />
                )}
              </IconButton>
            </div>
          )}

          {/* Secondary actions */}
          <div className="mt-6 flex items-center justify-center gap-2">
            <IconButton
              label={track.favorite ? 'Remove from favourites' : 'Add to favourites'}
              size={38}
              className={cx(track.favorite && 'text-accent')}
              onClick={() => void playerActions.setFavorite(track.id, !track.favorite)}
            >
              <Heart className={cx('h-[18px] w-[18px]', track.favorite && 'fill-current')} />
            </IconButton>

            <IconButton
              label="Save to playlist"
              title="Add to, or remove from, your playlists"
              size={38}
              onClick={() => openAddToPlaylist([track.id])}
            >
              <ListPlus className="h-[18px] w-[18px]" />
            </IconButton>

            <IconButton
              label={
                hasLyrics
                  ? showLyrics
                    ? 'Hide lyrics'
                    : 'Show lyrics'
                  : findingLyrics
                    ? 'Looking for lyrics'
                    : 'Find lyrics online'
              }
              size={38}
              active={showLyrics}
              disabled={findingLyrics || (!hasLyrics && !canFindLyrics)}
              title={
                hasLyrics
                  ? undefined
                  : canFindLyrics
                    ? 'This track has no lyrics — look for them online'
                    : 'No lyrics in this file. Turn on online lyrics in Settings to look for them.'
              }
              onClick={() => {
                // With no lyrics yet, the button's job is to go and find them
                // rather than to toggle a panel that has nothing in it.
                if (hasLyrics) setShowLyrics((value) => !value);
                else void findLyricsNow();
              }}
            >
              {findingLyrics ? (
                <Spinner size={16} />
              ) : hasLyrics ? (
                <Mic2 className="h-[18px] w-[18px]" />
              ) : (
                <SearchIcon className="h-[18px] w-[18px]" />
              )}
            </IconButton>

            <IconButton
              label="Open the equaliser"
              size={38}
              onClick={() => {
                setOpen(false);
                navigate('/equalizer');
              }}
            >
              <SlidersHorizontal className="h-[18px] w-[18px]" />
            </IconButton>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Whether this track has stems yet, or a way to make some. */
function StemStatusRow({
  status,
  mixerOpen,
  onProcess,
  onToggleMixer,
  canSave,
  onSave,
  onRemove,
}: {
  status: StemStatus;
  mixerOpen: boolean;
  onProcess(): void;
  onToggleMixer(): void;
  /** Saving to this device is possible right now (Android app, PC reachable). */
  canSave: boolean;
  onSave(job: JobState): void;
  onRemove(saved: SavedStems): void;
}) {
  if (status.kind === 'idle' || status.kind === 'unavailable') return null;

  if (status.kind === 'processing') {
    return (
      <div className="mt-3 flex items-center gap-1.5 text-2xs text-muted">
        <Spinner size={12} />
        <span className="min-w-0 truncate tabular-nums">{status.stage}…</span>
        <span className="shrink-0 tabular-nums">{Math.round(status.progress)}%</span>
      </div>
    );
  }

  if (status.kind === 'ready') {
    const saved = status.saved;
    return (
      <div className="mt-3 flex flex-col items-start gap-1.5">
        <button
          type="button"
          onClick={onToggleMixer}
          aria-expanded={mixerOpen}
          title={mixerOpen ? 'Hide the stem mixer' : 'Mix vocals, drums, bass and more'}
          className="flex flex-wrap items-center gap-1.5 self-start"
        >
          {status.job.stems.map((stem) => (
            <Chip key={stem.name} tone="accent">
              {stem.name}
            </Chip>
          ))}
          {mixerOpen ? (
            <ChevronUp className="h-3.5 w-3.5 text-subtle" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 text-subtle" />
          )}
        </button>
        {saved ? (
          <div className="flex items-center gap-2 text-2xs text-muted">
            <Smartphone className="h-3.5 w-3.5" />
            <span>Saved on this phone</span>
            <button
              type="button"
              onClick={() => onRemove(saved)}
              className="mx-tap inline-flex items-center gap-1 text-subtle hover:text-danger"
            >
              <Trash2 className="h-3 w-3" />
              Remove
            </button>
          </div>
        ) : (
          canSave && (
            <Button size="sm" variant="ghost" onClick={() => onSave(status.job)}>
              <Smartphone className="h-3.5 w-3.5" />
              Save to phone
            </Button>
          )
        )}
      </div>
    );
  }

  return (
    <Button size="sm" variant="secondary" className="mt-3 self-start" onClick={onProcess}>
      <Scissors className="h-3.5 w-3.5" />
      Split into stems
    </Button>
  );
}

/** Seek bar with its own subscription, so the rest of the view stays static. */
function NowPlayingSeek({ durationMs }: { durationMs: number }) {
  const positionSec = usePlayerPosition((state) => state.positionSec);
  const durationSec = usePlayerPosition((state) => state.durationSec);
  const [dragging, setDragging] = useState<number | null>(null);

  // Prefer the decoder's duration, but fall back to the tag for the moment
  // before metadata arrives.
  const total = durationSec > 0 ? durationSec : durationMs / 1000;
  const shown = dragging ?? positionSec;

  return (
    <div className="mt-6">
      <Slider
        label="Seek"
        value={shown}
        min={0}
        max={total > 0 ? total : 1}
        step={0.5}
        onValueChange={setDragging}
        onCommit={(value) => {
          playerActions.seek(value);
          setDragging(null);
        }}
      />
      <div className="mt-1 flex justify-between text-2xs tabular-nums text-subtle">
        <span>{formatDuration(shown * 1000)}</span>
        <span>{total > 0 ? `-${formatDuration((total - shown) * 1000)}` : '--:--'}</span>
      </div>
    </div>
  );
}
