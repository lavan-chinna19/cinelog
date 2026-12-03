/** Movie vs series helpers shared by web and mobile (pure, unit tested). */
import type { MediaType } from './types';

export type MediaFilter = MediaType | 'all';

/** Stable key for a title: TMDB movie and TV ids collide, so the type is part of the identity. */
export const titleKey = (mediaType: MediaType | null | undefined, tmdbId: number) => `${mediaType ?? 'movie'}:${tmdbId}`;

/** In-app route for a title's page: /movie/123 or /tv/123 (same path on web and mobile). */
export const titleHref = (tmdbId: number, mediaType: MediaType | null | undefined = 'movie') => `/${mediaType === 'tv' ? 'tv' : 'movie'}/${tmdbId}`;

export const mediaLabel = (t: MediaType | null | undefined) => (t === 'tv' ? 'Series' : 'Movie');

/** Keep rows of one type ('all' keeps everything). Rows without a type are movies (pre-series data). */
export function filterByMedia<T>(rows: T[], filter: MediaFilter, get: (r: T) => MediaType | null | undefined): T[] {
  if (filter === 'all') return rows;
  return rows.filter((r) => (get(r) ?? 'movie') === filter);
}

/** TMDB series status → short label. */
export function seriesStatusLabel(status: string | null | undefined): string | null {
  if (!status) return null;
  switch (status) {
    case 'Returning Series': return 'Returning';
    case 'Ended': return 'Ended';
    case 'Canceled': case 'Cancelled': return 'Cancelled';
    case 'In Production': return 'In production';
    case 'Planned': return 'Planned';
    case 'Pilot': return 'Pilot';
    default: return status;
  }
}

/** "3 seasons · 30 episodes" (parts omitted when unknown). */
export function seasonsLabel(seasons: number | null | undefined, episodes?: number | null): string {
  const parts: string[] = [];
  if (seasons) parts.push(`${seasons} season${seasons === 1 ? '' : 's'}`);
  if (episodes) parts.push(`${episodes} episode${episodes === 1 ? '' : 's'}`);
  return parts.join(' · ');
}
