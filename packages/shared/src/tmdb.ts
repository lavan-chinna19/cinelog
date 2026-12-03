/**
 * Reusable TMDB service. Requests go through the `tmdb` Supabase Edge Function so the
 * TMDB credential never ships in client code. Image URLs are public CDN paths.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { MediaType, MovieDetails, TmdbMovie } from './types';
import { parseWatchProviders } from './links';

export const TMDB_IMG = 'https://image.tmdb.org/t/p';
export type PosterSize = 'w92' | 'w154' | 'w185' | 'w342' | 'w500' | 'w780' | 'original';

export function posterUrl(path: string | null | undefined, size: PosterSize = 'w342'): string | null {
  return path ? `${TMDB_IMG}/${size}${path}` : null;
}
export function backdropUrl(path: string | null | undefined, size: 'w780' | 'w1280' | 'original' = 'w1280') {
  return path ? `${TMDB_IMG}/${size}${path}` : null;
}

/** TMDB's fixed movie genre ids (search results only return ids). */
export const TMDB_GENRES: Record<number, string> = {
  28: 'Action', 12: 'Adventure', 16: 'Animation', 35: 'Comedy', 80: 'Crime', 99: 'Documentary',
  18: 'Drama', 10751: 'Family', 14: 'Fantasy', 36: 'History', 27: 'Horror', 10402: 'Music',
  9648: 'Mystery', 10749: 'Romance', 878: 'Science Fiction', 10770: 'TV Movie', 53: 'Thriller',
  10752: 'War', 37: 'Western',
};

/** Normalise a TMDB movie (or, for Phase 2, TV) object. */
export function normaliseTmdb(r: any, mediaType?: MediaType): TmdbMovie {
  const type: MediaType = mediaType ?? (r.media_type === 'tv' || (r.name && !r.title) ? 'tv' : 'movie');
  return {
    tmdb_id: r.id,
    media_type: type,
    vote_average: typeof r.vote_average === 'number' ? r.vote_average : null,
    title: r.title ?? r.name ?? r.original_title ?? r.original_name ?? 'Untitled',
    release_date: r.release_date || r.first_air_date || null,
    poster_path: r.poster_path ?? null,
    backdrop_path: r.backdrop_path ?? null,
    overview: r.overview || null,
    genres: r.genres ? r.genres.map((g: any) => g.name) : (r.genre_ids ?? []).map((id: number) => TMDB_GENRES[id]).filter(Boolean),
    runtime: r.runtime ?? (Array.isArray(r.episode_run_time) ? r.episode_run_time[0] ?? null : null),
  };
}
const normalise = (r: any) => normaliseTmdb(r);

/** Full details from one TMDB call with append_to_response=credits,external_ids,watch/providers. */
export function normaliseDetails(r: any, mediaType: MediaType = 'movie', region = 'IN'): MovieDetails {
  const base = normaliseTmdb(r, mediaType);
  const crew: any[] = r.credits?.crew ?? [];
  return {
    ...base,
    tagline: r.tagline || null,
    cast: (r.credits?.cast ?? []).slice(0, 12).map((c: any) => ({ id: c.id, name: c.name, character: c.character || null, profile_path: c.profile_path ?? null })),
    directors: crew.filter((c) => c.job === 'Director').map((c) => c.name).slice(0, 3),
    imdb_id: r.external_ids?.imdb_id ?? r.imdb_id ?? null,
    wikidata_id: r.external_ids?.wikidata_id ?? null,
    providers: parseWatchProviders(r['watch/providers']?.results, region),
  };
}

export class TmdbError extends Error {}

/**
 * `endpoint`: URL of the Next.js TMDB proxy (web: '/api/tmdb'; mobile: 'https://<site>/api/tmdb').
 * Without it, the Supabase Edge Function 'tmdb' is used.
 */
export function createTmdbService(supabase: SupabaseClient, opts: { endpoint?: string } = {}) {
  async function viaEndpoint<T>(body: Record<string, unknown>): Promise<T> {
    const { data: { session } } = await supabase.auth.getSession();
    const res = await fetch(opts.endpoint!, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', ...(session ? { Authorization: `Bearer ${session.access_token}` } : {}) },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data?.error) throw new TmdbError(data?.error || 'Movie service is unavailable right now.');
    return data as T;
  }
  async function call<T>(body: Record<string, unknown>): Promise<T> {
    if (opts.endpoint) return viaEndpoint<T>(body);
    const { data, error } = await supabase.functions.invoke('tmdb', { body });
    if (error) {
      let msg = 'Movie service is unavailable right now.';
      try { const ctx = await (error as any).context?.json?.(); if (ctx?.error) msg = ctx.error; } catch { /* ignore */ }
      throw new TmdbError(msg);
    }
    if ((data as any)?.error) throw new TmdbError((data as any).error);
    return data as T;
  }

  return {
    async search(query: string, page = 1) {
      const q = query.trim();
      if (!q) return { items: [] as TmdbMovie[], page: 1, hasMore: false };
      const data = await call<any>({ action: 'search', query: q, page });
      return {
        items: (data.results ?? []).map(normalise) as TmdbMovie[],
        page: data.page ?? page,
        hasMore: (data.page ?? 1) < (data.total_pages ?? 1),
      };
    },
    async details(tmdbId: number): Promise<TmdbMovie> {
      return normalise(await call<any>({ action: 'details', id: tmdbId }));
    },
    async trending(mediaType: MediaType = 'movie'): Promise<TmdbMovie[]> {
      const data = mediaType === 'movie' ? await call<any>({ action: 'trending' })
        : await call<any>({ action: 'get', path: `/trending/${mediaType}/week` });
      return (data.results ?? []).map((r: any) => normaliseTmdb(r, mediaType));
    },
    /** Generic, whitelisted TMDB GET through the proxy (paths are checked server-side). */
    async get<T = any>(path: string, params: Record<string, string | number> = {}): Promise<T> {
      return call<T>({ action: 'get', path, params });
    },
    /** Overview, genres, runtime, cast, external ids and watch providers in one request. */
    async full(tmdbId: number, mediaType: MediaType = 'movie', region = 'IN'): Promise<MovieDetails> {
      const data = await call<any>({ action: 'get', path: `/${mediaType}/${tmdbId}`, params: { append_to_response: 'credits,external_ids,watch/providers' } });
      return normaliseDetails(data, mediaType, region);
    },
    async externalIds(tmdbId: number, mediaType: MediaType = 'movie') {
      return call<{ imdb_id?: string | null; wikidata_id?: string | null }>({ action: 'get', path: `/${mediaType}/${tmdbId}/external_ids` });
    },
    async watchProviders(tmdbId: number, mediaType: MediaType = 'movie', region = 'IN') {
      const data = await call<any>({ action: 'get', path: `/${mediaType}/${tmdbId}/watch/providers` });
      return parseWatchProviders(data.results, region);
    },
    async recommendations(tmdbId: number, mediaType: MediaType = 'movie'): Promise<TmdbMovie[]> {
      const data = await call<any>({ action: 'get', path: `/${mediaType}/${tmdbId}/recommendations` });
      return (data.results ?? []).map((r: any) => normaliseTmdb(r, mediaType));
    },
  };
}
export type TmdbService = ReturnType<typeof createTmdbService>;
