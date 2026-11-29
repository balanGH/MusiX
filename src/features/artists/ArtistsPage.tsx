/**
 * Artist grid (spec §29).
 *
 * Artists have no artwork of their own in an offline library — nothing embeds
 * an artist photo — so a tile falls back to `Artwork`'s stable-hued placeholder
 * unless a real photo has already been fetched from ArtistPage (spec §32); this
 * page only ever displays one, it never fetches on its own (spec §4).
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLoad } from '@ui/useLoad';
import { useNavigate } from 'react-router-dom';
import { Users } from 'lucide-react';
import { listArtists } from '@core/db/repositories/library';
import { getCachedArtistPhotoMap } from '@core/artists/onlinePhoto';
import { formatCount, formatDurationLong } from '@core/utils';
import { useLibrary } from '@state/libraryStore';
import { useSettings } from '@state/settingsStore';
import type { Artist } from '@core/types';
import { Artwork } from '@ui/Artwork';
import { VirtualGrid } from '@ui/VirtualList';
import { EmptyState, LoadFailed, Select, Spinner } from '@ui/primitives';
import { PageHeader } from '@ui/PageHeader';

const TILE_WIDTH = { small: 124, medium: 156, large: 196 } as const;

export function ArtistsPage() {
  const revision = useLibrary((state) => state.revision);
  const gridSize = useSettings((state) => state.gridSize);
  const sort = useSettings((state) => state.artistSort);
  const patchSettings = useSettings((state) => state.patch);
  const [photos, setPhotos] = useState<Map<string, string>>(new Map());

  const load = useLoad(
    () => listArtists(sort, sort === 'trackCount' ? 'desc' : 'asc'),
    [sort, revision],
  );
  const artists = useMemo<Artist[]>(() => load.data ?? [], [load.data]);

  // Never in the effect above: a photo-lookup failure must not be able to
  // keep the artist grid itself from rendering.
  useEffect(() => {
    let cancelled = false;
    void getCachedArtistPhotoMap().then(
      (found) => {
        if (!cancelled) setPhotos(found);
      },
      // Tiles fall back to their placeholder; not worth an error on screen.
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [revision]);

  const minTileWidth = TILE_WIDTH[gridSize];
  // Caption under the round photo: name plus the track-count line.
  const captionHeight = 48;

  const renderTile = useCallback(
    (index: number) => {
      const artist = artists[index];
      return artist ? <ArtistCard artist={artist} photoArtworkId={photos.get(artist.id) ?? null} /> : null;
    },
    [artists, photos],
  );

  const header = useMemo(
    () => (
      <PageHeader
        title="Artists"
        stats={`${formatCount(artists.length)} artist${artists.length === 1 ? '' : 's'}`}
        actions={
          <Select
            label="Sort artists by"
            className="ml-auto"
            value={sort}
            options={[
              { value: 'name', label: 'Name' },
              { value: 'trackCount', label: 'Most tracks' },
            ]}
            onChange={(value) => patchSettings({ artistSort: value })}
          />
        }
      />
    ),
    [artists.length, sort, patchSettings],
  );

  if (load.status === 'loading') {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner size={20} />
      </div>
    );
  }
  if (load.status === 'failed' && !load.data) {
    return <LoadFailed what="your artists" onRetry={load.retry} />;
  }

  return (
    <VirtualGrid
      count={artists.length}
      minTileWidth={minTileWidth}
      captionHeight={captionHeight}
      renderTile={renderTile}
      header={header}
      ariaLabel="Artists"
      className="px-4 sm:px-6"
      paddingBottom={32}
      emptyState={
        <EmptyState
          icon={<Users className="h-8 w-8" />}
          title="No artists yet"
          body="Artists are derived from the tags on your tracks."
        />
      }
    />
  );
}

export function ArtistCard({
  artist,
  photoArtworkId = null,
}: {
  artist: Artist;
  /** A real photo fetched from Deezer via ArtistPage, if one exists yet. */
  photoArtworkId?: string | null;
}) {
  const navigate = useNavigate();

  return (
    <div className="group/card flex h-full flex-col items-center text-center">
      <button
        type="button"
        onClick={() => navigate(`/artists/${artist.id}`)}
        className="block w-full rounded-full focus-visible:outline-offset-4"
        aria-label={`Open ${artist.name}`}
      >
        {/* Never `artist.artworkId`: nothing in an audio file is a photo of the
            artist, only of an album — that field is really "one of their
            covers, arbitrarily", and showing it as if it were a portrait
            reads as a wrong picture, not a missing one. `photoArtworkId` is a
            real photo (see core/artists/onlinePhoto.ts); absent that, `Artwork`'s
            own placeholder (a stable-hued tile keyed by name) is the honest
            choice. */}
        <Artwork
          artworkId={photoArtworkId}
          name={artist.name}
          rounded="full"
          className="aspect-square w-full shadow-card transition group-hover/card:brightness-110"
          decorative
        />
      </button>
      <button
        type="button"
        onClick={() => navigate(`/artists/${artist.id}`)}
        className="mt-2 w-full"
      >
        <span className="block truncate text-xs font-medium text-text">{artist.name}</span>
      </button>
      <span className="truncate text-2xs text-muted">
        {formatCount(artist.trackCount)} track{artist.trackCount === 1 ? '' : 's'} ·{' '}
        {formatDurationLong(artist.durationMs)}
      </span>
    </div>
  );
}
