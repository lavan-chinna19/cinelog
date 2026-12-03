/**
 * Reusable TMDB service. Requests go through the `tmdb` Supabase Edge Function so the
 * TMDB credential never ships in client code. Image URLs are public CDN paths.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { MediaType, MovieDetails, SearchKind, SeasonSummary, TmdbMovie } from './types';
import { parseWatchProviders, type WatchLinkMap } from './links';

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

/** TMDB's TV-only genre ids (TV shares the rest with movies). */
export const TMDB_TV_GENRES: Record<number, string> = {
  10759: 'Action & Adventure', 10762: 'Kids', 10763: 'News', 10764: 'Reality', 10765: 'Sci-Fi & Fantasy',
  10766: 'Soap', 10767: 'Talk', 10768: 'War & Politics',
};
const genreName = (id: number) => TMDB_GENRES[id] ?? TMDB_TV_GENRES[id];
const intOrNull = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null);

/** Normalise a TMDB movie or TV object (search, multi-search, details, recommendations). */
export function normaliseTmdb(r: any, mediaType?: MediaType): TmdbMovie {
  const type: MediaType = mediaType ?? (r.media_type === 'tv' || (r.name && !r.title) ? 'tv' : 'movie');
  const out: TmdbMovie = {
    tmdb_id: r.id,
    media_type: type,
    vote_average: typeof r.vote_average === 'number' ? r.vote_average : null,
    title: r.title ?? r.name ?? r.original_title ?? r.original_name ?? 'Untitled',
    release_date: r.release_date || r.first_air_date || null,
    poster_path: r.poster_path ?? null,
    backdrop_path: r.backdrop_path ?? null,
    overview: r.overview || null,
    genres: r.genres ? r.genres.map((g: any) => g.name) : (r.genre_ids ?? []).map(genreName).filter(Boolean),
    runtime: type === 'tv'
      ? intOrNull(Array.isArray(r.episode_run_time) ? r.episode_run_time[0] : null) ?? intOrNull(r.last_episode_to_air?.runtime)
      : intOrNull(r.runtime),
  };
  if (type === 'tv') {
    out.number_of_seasons = intOrNull(r.number_of_seasons);
    out.number_of_episodes = intOrNull(r.number_of_episodes);
  }
  return out;
}

/** Only movies and series (multi-search also returns people). */
export function isTitleResult(r: any): boolean {
  return r?.media_type === 'movie' || r?.media_type === 'tv';
}
const normalise = (r: any) => normaliseTmdb(r);

/**
 * Full details from one TMDB call with append_to_response=credits,external_ids,watch/providers
 * (series: aggregate_credits instead of credits, so cast spans every season).
 */
export function normaliseDetails(r: any, mediaType: MediaType = 'movie', region = 'IN'): MovieDetails {
  const base = normaliseTmdb(r, mediaType);
  const crew: any[] = r.credits?.crew ?? [];
  const castSrc: any[] = (mediaType === 'tv' && r.aggregate_credits?.cast) ? r.aggregate_credits.cast : (r.credits?.cast ?? []);
  const d: MovieDetails = {
    ...base,
    tagline: r.tagline || null,
    cast: castSrc.slice(0, 12).map((c: any) => ({
      id: c.id, name: c.name, profile_path: c.profile_path ?? null,
      character: c.character || (Array.isArray(c.roles) ? c.roles.map((x: any) => x.character).filter(Boolean)[0] : null) || null,
    })),
    directors: crew.filter((c) => c.job === 'Director').map((c) => c.name).slice(0, 3),
    imdb_id: r.external_ids?.imdb_id ?? r.imdb_id ?? null,
    wikidata_id: r.external_ids?.wikidata_id ?? null,
    providers: parseWatchProviders(r['watch/providers']?.results, region),
  };
  if (mediaType === 'tv') {
    d.status = r.status || null;
    d.creators = (r.created_by ?? []).map((c: any) => c.name).filter(Boolean);
    d.networks = (r.networks ?? []).map((n: any) => n.name).filter(Boolean);
    d.last_air_date = r.last_air_date || null;
    const le = r.last_episode_to_air;
    d.last_episode_to_air = le && Number.isInteger(le.season_number) && Number.isInteger(le.episode_number)
      ? { season_number: le.season_number, episode_number: le.episode_number, air_date: le.air_date || null } : null;
    d.seasons = (r.seasons ?? []).map((x: any): SeasonSummary => ({
      season_number: x.season_number, name: x.name || `Season ${x.season_number}`, air_date: x.air_date || null,
      episode_count: intOrNull(x.episode_count) ?? 0, poster_path: x.poster_path ?? null,
    }))
      // regular seasons first, "Specials" (season 0) last
      .sort((a: SeasonSummary, b: SeasonSummary) => (a.season_number === 0 ? 1 : 0) - (b.season_number === 0 ? 1 : 0) || a.season_number - b.season_number);
  }
  return d;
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
    /** kind 'movie' (default, the original action), 'tv' (series) or 'all' (multi-search, movies + series only). */
    async search(query: string, page = 1, kind: SearchKind = 'movie') {
      const q = query.trim();
      if (!q) return { items: [] as TmdbMovie[], page: 1, hasMore: false };
      const data = kind === 'movie'
        ? await call<any>({ action: 'search', query: q, page })
        : await call<any>({ action: 'get', path: kind === 'tv' ? '/search/tv' : '/search/multi', params: { query: q, page } });
      const raw: any[] = data.results ?? [];
      const items = kind === 'movie' ? raw.map((r) => normaliseTmdb(r, 'movie'))
        : kind === 'tv' ? raw.map((r) => normaliseTmdb(r, 'tv'))
        : raw.filter(isTitleResult).map((r) => normaliseTmdb(r, r.media_type));
      return { items, page: data.page ?? page, hasMore: (data.page ?? 1) < (data.total_pages ?? 1) };
    },
    async details(tmdbId: number, mediaType: MediaType = 'movie'): Promise<TmdbMovie> {
      if (mediaType === 'tv') return normaliseTmdb(await call<any>({ action: 'get', path: `/tv/${tmdbId}` }), 'tv');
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
      const append = mediaType === 'tv' ? 'aggregate_credits,external_ids,watch/providers' : 'credits,external_ids,watch/providers';
      const data = await call<any>({ action: 'get', path: `/${mediaType}/${tmdbId}`, params: { append_to_response: append } });
      return normaliseDetails(data, mediaType, region);
    },
    /** One season's episode list (series). */
    async season(tmdbId: number, seasonNumber: number) {
      return call<any>({ action: 'get', path: `/tv/${tmdbId}/season/${seasonNumber}` });
    },
    async externalIds(tmdbId: number, mediaType: MediaType = 'movie') {
      return call<{ imdb_id?: string | null; wikidata_id?: string | null }>({ action: 'get', path: `/${mediaType}/${tmdbId}/external_ids` });
    },
    async watchProviders(tmdbId: number, mediaType: MediaType = 'movie', region = 'IN') {
      const data = await call<any>({ action: 'get', path: `/${mediaType}/${tmdbId}/watch/providers` });
      return parseWatchProviders(data.results, region);
    },
    /**
     * Direct links to the title on each streaming platform (region IN), looked up server-side.
     * Never throws: an older proxy or a failed lookup → { source: 'none' } and callers fall back to search links.
     */
    async watchLinks(tmdbId: number, mediaType: MediaType, title: string, year?: string | number | null): Promise<WatchLinkMap> {
      try {
        const data = await call<WatchLinkMap>({ action: 'watch_links', id: tmdbId, media_type: mediaType, title, year: year ?? null, region: 'IN' });
        if (data && typeof data === 'object' && data.byProvider && data.byName) return data;
      } catch { /* fall through */ }
      return { source: 'none', byProvider: {}, byName: {} };
    },
    async recommendations(tmdbId: number, mediaType: MediaType = 'movie'): Promise<TmdbMovie[]> {
      const data = await call<any>({ action: 'get', path: `/${mediaType}/${tmdbId}/recommendations` });
      return (data.results ?? []).map((r: any) => normaliseTmdb(r, mediaType));
    },
  };
}
export type TmdbService = ReturnType<typeof createTmdbService>;
