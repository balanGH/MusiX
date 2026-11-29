/**
 * Favourites (spec §22).
 *
 * Backed by the sparse `favoritedAt` index, so this is an index scan over
 * exactly the favourites rather than a filter over the library — see the note
 * in core/db/schema.ts about why booleans became nullable timestamps.
 */

import { useMemo } from 'react';
import { useLoad } from '@ui/useLoad';
import { Heart } from 'lucide-react';
import { favorites } from '@core/db/repositories/tracks';
import { formatDurationLong } from '@core/utils';
import { useLibrary } from '@state/libraryStore';
import { useUi } from '@state/uiStore';
import { playerActions } from '@state/playerStore';
import type { Track } from '@core/types';
import { Button, EmptyState, LoadFailed, Spinner } from '@ui/primitives';
import { PageHeader, PlayActions, trackStats } from '@ui/PageHeader';
import { TrackList } from '@ui/TrackList';

export function FavoritesPage() {
  const revision = useLibrary((state) => state.revision);
  const openAddToPlaylist = useUi((state) => state.openAddToPlaylist);
  // Bumped by every heart toggle, wherever it happens. Without it an
  // un-hearted song stayed in this list, and in the stats, until you left.
  const favoritesRevision = useUi((state) => state.favoritesRevision);
  const load = useLoad(() => favorites(), [revision, favoritesRevision]);
  const tracks = useMemo<Track[]>(() => load.data ?? [], [load.data]);

  const ids = useMemo(() => tracks.map((track) => track.id), [tracks]);
  const totalDuration = useMemo(
    () => tracks.reduce((sum, track) => sum + track.durationMs, 0),
    [tracks],
  );

  if (load.status === 'loading') {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner size={20} />
      </div>
    );
  }
  if (load.status === 'failed' && !load.data) {
    return <LoadFailed what="your favourites" onRetry={load.retry} />;
  }

  const header = (
    <PageHeader
      eyebrow="Collection"
      title="Favourites"
      stats={trackStats(tracks.length, totalDuration)}
      subtitle={
        tracks.length > 0
          ? `${formatDurationLong(totalDuration)} of music you marked as a favourite`
          : undefined
      }
      actions={
        <>
          <PlayActions
            count={ids.length}
            onPlay={() => void playerActions.playTracks(ids, 0, false)}
            onShuffle={() => void playerActions.playTracks(ids, 0, true)}
            onAddToQueue={() => playerActions.addToQueue(ids)}
          />
          {ids.length > 0 && (
            <Button variant="ghost" onClick={() => openAddToPlaylist(ids)}>
              Save as playlist
            </Button>
          )}
        </>
      }
    />
  );

  return (
    <TrackList
      ids={ids}
      ariaLabel="Favourite tracks"
      header={header}
      emptyState={
        <EmptyState
          icon={<Heart className="h-8 w-8" />}
          title="No favourites yet"
          body="Tap the heart on any track — in a list, in the player bar, or in Now Playing — and it will show up here."
        />
      }
    />
  );
}
