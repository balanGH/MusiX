/**
 * Search (spec §23).
 *
 * Entirely local. The input is debounced by 120 ms — long enough to avoid
 * re-scoring the index on every keypress, short enough that results feel
 * instant.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search as SearchIcon, X } from 'lucide-react';

import {
  EMPTY_RESULTS,
  searchLibrary,
  searchSuggestions,
  type SearchResults,
} from '@core/search';

import { getCachedArtistPhoto } from '@core/artists/onlinePhoto';
import { useBackendFeatures } from '@core/net/serverStatus';
import { formatCount } from '@core/utils';
import { useLibrary } from '@state/libraryStore';
import { playerActions } from '@state/playerStore';
import { Artwork } from '@ui/Artwork';
import {
  Button,
  EmptyState,
  IconButton,
  SectionHeader,
  Spinner,
  cx,
} from '@ui/primitives';

import { PlayActions } from '@ui/PageHeader';
import { TrackList } from '@ui/TrackList';

import {
  searchOnline,
  type OnlineSong,
} from './onlineDownloader';

import { OnlineResults } from './OnlineResults';


/**
 * Extra pause before going online, on top of the local search's debounce.
 * The local search is free; an online one is a real request to the PC.
 */
const ONLINE_SEARCH_DELAY_MS = 450;

export function SearchPage() {
  const revision = useLibrary((state) => state.revision);
  const trackCount = useLibrary((state) => state.counts.tracks);
  const navigate = useNavigate();
  // Online search runs on the backend; in the Android app without a PC server
  // it is skipped entirely rather than failing on every query.
  const onlineAvailable = useBackendFeatures().visible;
  const inputRef = useRef<HTMLInputElement>(null);

  const [query, setQuery] = useState('');

  const [results, setResults] =
    useState<SearchResults>(EMPTY_RESULTS);

  const [searching, setSearching] =
    useState(false);

  const [suggestions, setSuggestions] =
    useState<string[]>([]);

  const [onlineResults, setOnlineResults] =
    useState<OnlineSong[]>([]);

  const [searchingOnline, setSearchingOnline] =
    useState(false);

  const [artistPhotos, setArtistPhotos] = useState<Map<string, string>>(new Map());

  // Focus once, on arrival. It used to re-run on every library change (the
  // end of a scan), popping the phone keyboard up mid-scroll.
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    void searchSuggestions().then(setSuggestions, () => undefined);
  }, [revision]);

  // Shows a photo already fetched from ArtistPage, if any — never fetches one
  // itself (spec §4), and a lookup failure here can only ever leave the
  // placeholder showing, never break the results themselves.
  useEffect(() => {
    if (results.artists.length === 0) {
      setArtistPhotos(new Map());
      return;
    }
    let cancelled = false;
    void Promise.all(results.artists.map((artist) => getCachedArtistPhoto(artist.id))).then(
      (found) => {
        if (cancelled) return;
        setArtistPhotos(
          new Map(
            found
              .map((artworkId, index) => [results.artists[index]!.id, artworkId] as const)
              .filter((entry): entry is [string, string] => Boolean(entry[1])),
          ),
        );
      },
    );
    return () => {
      cancelled = true;
    };
  }, [results.artists]);

  // Debounce. The cleanup cancels a pending search when the query changes
  // again, so only the final keystroke does work.
  // Search local library first.
  // If nothing is found locally, search online.
  useEffect(() => {
    const trimmed = query.trim();

    if (!trimmed) {
      setResults(EMPTY_RESULTS);
      setOnlineResults([]);
      setSearching(false);
      setSearchingOnline(false);
      return;
    }

    setSearching(true);
    setSearchingOnline(false);
    setOnlineResults([]);

    let cancelled = false;
    // Aborts the online request too, not just its result: typing a song name
    // used to leave a backend search running for every keystroke.
    const abort = new AbortController();

    const timer = setTimeout(() => {
      void searchLibrary(trimmed)
        .then(async (found) => {
          if (cancelled) return;

          setResults(found);
          setSearching(false);

          const hasLocalResults =
            found.tracks.length > 0 ||
            found.albums.length > 0 ||
            found.artists.length > 0 ||
            found.genres.length > 0;

          // Found something locally, or there is nowhere to look online.
          if (hasLocalResults || !onlineAvailable) {
            return;
          }

          // Nothing locally — search online, once typing has paused: each
          // online search is a real request to the PC.
          setSearchingOnline(true);
          await new Promise((resolve) => setTimeout(resolve, ONLINE_SEARCH_DELAY_MS));
          if (cancelled) return;

          try {
            const online = await searchOnline(trimmed, abort.signal);

            if (!cancelled) {
              setOnlineResults(online);
            }
          } catch (error) {
            if (cancelled) return;
            console.error(
              'Online search failed:',
              error,
            );

            if (!cancelled) {
              setOnlineResults([]);
            }
          } finally {
            if (!cancelled) {
              setSearchingOnline(false);
            }
          }
        })
        .catch((error) => {
          if (cancelled) return;

          console.error(
            'Local search failed:',
            error,
          );

          setResults(EMPTY_RESULTS);
          setSearching(false);
        });
    }, 120);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      abort.abort();
    };
  }, [query, revision, onlineAvailable]);

  const trackIds = useMemo(() => results.tracks.map((track) => track.id), [results.tracks]);

  const runSuggestion = useCallback((value: string) => {
    setQuery(value);
    inputRef.current?.focus();
  }, []);

  const hasQuery = query.trim().length > 0;
  const hasResults =
    results.tracks.length > 0 ||
    results.albums.length > 0 ||
    results.artists.length > 0 ||
    results.genres.length > 0;

  const header = (
    <div className="px-4 pt-4 sm:px-6">
      {/* Search field */}
      <div className="relative">
        <SearchIcon className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" />
        <input
          ref={inputRef}
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={`Search ${formatCount(trackCount)} tracks, albums, artists…`}
          aria-label="Search your library"
          className={cx(
            'h-12 w-full rounded-xl border border-line bg-surface pl-10 pr-10 text-sm outline-none',
            'placeholder:text-subtle focus-visible:border-accent',
          )}
        />
        {hasQuery && (
          <IconButton
            label="Clear search"
            size={32}
            className="mx-tap absolute right-2 top-1/2 -translate-y-1/2"
            onClick={() => {
              setQuery('');
              inputRef.current?.focus();
            }}
          >
            <X className="h-3.5 w-3.5" />
          </IconButton>
        )}
      </div>
      {hasQuery &&
        results.tracks.length === 0 &&
        results.albums.length === 0 &&
        results.artists.length === 0 &&
        results.genres.length === 0 && (

          <>

            {searchingOnline && (

              <div className="mt-6 text-sm text-subtle">
                Searching online…
              </div>

            )}

            {!searchingOnline &&
              onlineResults.length > 0 && (

                <OnlineResults
                  results={onlineResults}
                />

              )}

          </>

        )}


      {/* Suggestions before anything is typed */}
      {!hasQuery && suggestions.length > 0 && (
        <div className="mt-6">
          <SectionHeader title="Your most-played artists" />
          <div className="mt-3 flex flex-wrap gap-2">
            {suggestions.map((suggestion) => (
              <Button key={suggestion} size="sm" variant="secondary" onClick={() => runSuggestion(suggestion)}>
                {suggestion}
              </Button>
            ))}
          </div>
          <p className="mt-6 text-2xs leading-relaxed text-subtle">
            Search matches titles, artists, albums, genres, composers, filenames and folder names.
            It runs entirely on this device — no query ever leaves it.
          </p>
        </div>
      )}

      {/* Artists and albums */}
      {hasQuery && results.artists.length > 0 && (
        <section className="mt-6">
          <SectionHeader title="Artists" />
          <div className="mx-scroll -mx-1 mt-3 flex gap-3 overflow-x-auto px-1 pb-2">
            {results.artists.map((artist) => (
              <button
                key={artist.id}
                type="button"
                onClick={() => navigate(`/artists/${artist.id}`)}
                className="flex w-24 shrink-0 flex-col items-center gap-1.5 text-center"
              >
                {/* Not `artist.artworkId` — see ArtistCard in ArtistsPage.tsx.
                    `artistPhotos` holds any real photo already fetched from
                    ArtistPage. */}
                <Artwork
                  artworkId={artistPhotos.get(artist.id) ?? null}
                  name={artist.name}
                  size={80}
                  rounded="full"
                  decorative
                />
                <span className="w-full truncate text-2xs text-text">{artist.name}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {hasQuery && results.albums.length > 0 && (
        <section className="mt-4">
          <SectionHeader title="Albums" />
          <div className="mx-scroll -mx-1 mt-3 flex gap-3 overflow-x-auto px-1 pb-2">
            {results.albums.map((album) => (
              <button
                key={album.id}
                type="button"
                onClick={() => navigate(`/albums/${album.id}`)}
                className="flex w-28 shrink-0 flex-col gap-1.5 text-left"
              >
                <Artwork
                  artworkId={album.artworkId}
                  name={album.name}
                  size={112}
                  rounded="lg"
                  decorative
                />
                <span className="truncate text-2xs font-medium text-text">{album.name}</span>
                <span className="-mt-1 truncate text-2xs text-muted">{album.albumArtist}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {hasQuery && results.tracks.length > 0 && (
        <div className="mt-5 flex flex-wrap items-center gap-2">
          <SectionHeader
            title="Tracks"
            subtitle={
              results.truncated
                ? `Showing the top ${results.tracks.length} matches`
                : `${formatCount(results.tracks.length)} match${results.tracks.length === 1 ? '' : 'es'}`
            }
          />
          <div className="ml-auto flex gap-2">
            <PlayActions
              count={trackIds.length}
              onPlay={() => void playerActions.playTracks(trackIds, 0, false)}
              onShuffle={() => void playerActions.playTracks(trackIds, 0, true)}
            />
          </div>
        </div>
      )}
    </div>
  );

  return (
    <TrackList
      ids={trackIds}
      ariaLabel="Search results"
      header={header}
      // A separate early `return` here (spinner vs. results) would swap the whole
      // tree — including `header`, which holds the focused input — forcing React
      // to remount it and drop focus mid-keystroke. Folding the spinner into
      // `emptyState` keeps `header` mounted in the same place throughout.
      emptyState={
        hasQuery && searching && !hasResults ? (
          <div className="flex flex-1 items-center justify-center py-16">
            <Spinner size={20} />
          </div>
        ) : hasQuery ? (

          <EmptyState
            icon={
              <SearchIcon className="h-8 w-8" />
            }
            title={
              searchingOnline
                ? 'Searching online…'
                : onlineResults.length > 0
                  ? 'Not found in your library'
                  : `Nothing matches “${query.trim()}”`
            }
            body={
              searchingOnline
                ? 'Looking for this song online.'
                : onlineResults.length > 0
                  ? 'Choose a result above to download it.'
                  : 'Try fewer words, or check the spelling.'
            }
          />

        )
          : (
            <div className="h-2" />
          )
      }
    />
  );
}
