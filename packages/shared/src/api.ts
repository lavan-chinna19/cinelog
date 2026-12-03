/**
 * CineLog data layer — the single source of business logic for web and mobile.
 * Every call runs as the signed-in user; Postgres RLS + RPCs enforce authorization.
 */
import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import type {
  AppNotification, BlogPost, ContinueItem, ConversationSummary, DiaryEntry, Friendship, MediaType, Message, Movie, Profile, ProfileLite,
  ProfileSummary, Recommendation, SeriesProgress, SetEpisodesResult, TmdbMovie, WatchlistEntry, WatchlistStatus,
} from './types';
import { airingParams, isEndedStatus, nextEpisode, showAiringFromTmdb, showProgress, sortContinue, watchedSet, type EpisodeRef, type ShowAiring } from './episodes';
import { todayISO } from './dates';
import type { WatchLinkMap } from './links';
import type { TmdbService } from './tmdb';
import { isValidRating } from './ratings';
import { interleaveTitles, mergeSuggestions, pickSeeds, type Suggestion } from './suggestions';
import { titleKey, type MediaFilter } from './media';
import { validateBlogPost, validateEmail, validatePassword, validateUsername } from './validation';

const LITE = 'id, username, avatar_url';
const MOVIE = 'id, tmdb_id, media_type, title, release_date, poster_path, backdrop_path, overview, genres, runtime, number_of_seasons, number_of_episodes';
const REC_SELECT = `id, sender_id, recipient_id, movie_id, media_type, message, watchlist_id, accepted_at, created_at,
  movie:movies(${MOVIE}), sender:profiles!movie_recommendations_sender_id_fkey(${LITE})`;

export class ApiError extends Error {}

function unwrap<T>(res: { data: T | null; error: { message: string } | null }): T {
  if (res.error) throw new ApiError(friendly(res.error.message));
  return res.data as T;
}
function friendly(msg: string): string {
  if (/duplicate key.*username/i.test(msg)) return 'That username is taken.';
  if (/JWT|not authenticated/i.test(msg)) return 'Your session expired. Please log in again.';
  if (/only message friends/i.test(msg)) return 'You can only message friends.';
  if (/watched_on_check/i.test(msg)) return 'The watched date can’t be in the future.';
  return msg;
}

/** Options for logging / editing a diary entry. `watched_on: null` = "No date". */
export interface WatchOpts { watched_on?: string | null; rating?: number | null; note?: string | null }

/**
 * RPC date argument: omitted → leave the param out so the RPC default (today) applies;
 * null → send null explicitly (stored undated); a date → that date (must not be in the future).
 */
export function dateParam(watchedOn: string | null | undefined): { p_watched_on?: string | null } {
  if (watchedOn === undefined) return {};
  if (watchedOn !== null && !/^\d{4}-\d{2}-\d{2}$/.test(watchedOn)) throw new ApiError('Use the date format YYYY-MM-DD.');
  return { p_watched_on: watchedOn };
}

/** null/undefined → null; otherwise must be 0.5–5 in half steps. */
function checkRating(r: number | null | undefined): number | null {
  if (r === null || r === undefined) return null;
  const n = Number(r);
  if (!isValidRating(n)) throw new ApiError('Ratings go from 0.5 to 5 in half-star steps.');
  return n;
}
/** PostgREST may send numeric as a string; diary rows always expose numbers. */
function numRatings<T extends { rating: any }>(rows: T[]): T[] {
  for (const r of rows) if (r.rating !== null && r.rating !== undefined) r.rating = Number(r.rating);
  return rows;
}

export type WatchlistSort = 'recent' | 'title' | 'release';
export type AddResult = { status: 'added' | 'exists'; watchlist_id: string };

export function createCineLogApi(supabase: SupabaseClient, tmdb?: TmdbService) {
  async function uid(): Promise<string> {
    const { data } = await supabase.auth.getSession();
    const id = data.session?.user.id;
    if (!id) throw new ApiError('Please log in.');
    return id;
  }

  // ───────────────────────── Auth ─────────────────────────
  const auth = {
    async usernameAvailable(username: string): Promise<boolean> {
      return unwrap(await supabase.rpc('username_available', { p_username: username })) as boolean;
    },
    async signUp(p: { username: string; email: string; password: string; redirectTo?: string }) {
      const err = validateUsername(p.username) || validateEmail(p.email) || validatePassword(p.password);
      if (err) throw new ApiError(err);
      if (!(await auth.usernameAvailable(p.username))) throw new ApiError('That username is taken.');
      const { data, error } = await supabase.auth.signUp({
        email: p.email.trim(),
        password: p.password,
        options: { data: { username: p.username.toLowerCase() }, emailRedirectTo: p.redirectTo },
      });
      if (error) throw new ApiError(error.message);
      return { needsConfirmation: !data.session };
    },
    /** Email or username + password. */
    async signIn(identifier: string, password: string) {
      const id = identifier.trim();
      if (!id || !password) throw new ApiError('Enter your email/username and password.');
      if (id.includes('@')) {
        const { error } = await supabase.auth.signInWithPassword({ email: id, password });
        if (error) throw new ApiError(error.message === 'Email not confirmed' ? 'Please confirm your email before logging in.' : 'Invalid login credentials');
        return;
      }
      const { data, error } = await supabase.functions.invoke('username-login', { body: { identifier: id, password } });
      if (error || !data?.session) {
        let msg = 'Invalid login credentials';
        try { const ctx = await (error as any)?.context?.json?.(); if (ctx?.error) msg = ctx.error; } catch { /* noop */ }
        throw new ApiError(msg);
      }
      const { error: e2 } = await supabase.auth.setSession(data.session);
      if (e2) throw new ApiError(e2.message);
    },
    async sendPasswordReset(email: string, redirectTo: string) {
      const err = validateEmail(email); if (err) throw new ApiError(err);
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo });
      if (error) throw new ApiError(error.message);
    },
    async updatePassword(password: string) {
      const err = validatePassword(password); if (err) throw new ApiError(err);
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw new ApiError(error.message);
    },
    async signOut() { await supabase.auth.signOut(); },

    // ── Guest / trial mode ──
    /** Try CineLog without an account (Supabase anonymous sign-in). */
    async continueAsGuest() {
      const { error } = await supabase.auth.signInAnonymously();
      if (error) throw new ApiError(/disabled/i.test(error.message) ? 'Guest mode is turned off right now. Please create an account.' : error.message);
    },
    async isGuest(): Promise<boolean> {
      const { data } = await supabase.auth.getSession();
      return Boolean(data.session?.user?.is_anonymous);
    },
    /** Turn the current guest into a real account. Everything they logged is kept. */
    async upgradeGuest(p: { username: string; email: string; password: string }) {
      const err = validateUsername(p.username) || validateEmail(p.email) || validatePassword(p.password);
      if (err) throw new ApiError(err);
      if (!(await auth.usernameAvailable(p.username))) throw new ApiError('That username is taken.');
      const { data, error } = await supabase.auth.updateUser({
        email: p.email.trim(), password: p.password, data: { username: p.username.toLowerCase() },
      });
      if (error) throw new ApiError(/already been registered|already exists/i.test(error.message) ? 'An account with this email already exists. Log in instead.' : error.message);
      // new JWT so is_anonymous=false takes effect for RLS
      await supabase.auth.refreshSession();
      return { needsConfirmation: Boolean(data.user?.new_email) };
    },
  };

  // ───────────────────────── Profiles ─────────────────────────
  const profiles = {
    async me(): Promise<Profile> {
      const id = await uid();
      return unwrap(await supabase.from('profiles').select('*').eq('id', id).single());
    },
    async byUsername(username: string): Promise<Profile | null> {
      return unwrap(await supabase.from('profiles').select('*').eq('username', username).maybeSingle());
    },
    async byId(id: string): Promise<Profile | null> {
      return unwrap(await supabase.from('profiles').select('*').eq('id', id).maybeSingle());
    },
    async update(patch: Partial<Pick<Profile, 'username' | 'display_name' | 'bio' | 'avatar_url' | 'privacy' | 'show_diary'>>) {
      if (patch.username) { const e = validateUsername(patch.username); if (e) throw new ApiError(e); }
      const id = await uid();
      return unwrap(await supabase.from('profiles').update(patch).eq('id', id).select('*').single()) as Profile;
    },
    /** Upload to avatars/<uid>/avatar-<ts>.<ext> and save the public URL on the profile. */
    async uploadAvatar(file: Blob | ArrayBuffer, contentType: string) {
      if (!/^image\/(jpeg|png|webp)$/.test(contentType)) throw new ApiError('Use a JPG, PNG or WebP image.');
      const size = file instanceof ArrayBuffer ? file.byteLength : file.size;
      if (size > 2 * 1024 * 1024) throw new ApiError('Images must be under 2 MB.');
      const id = await uid();
      const ext = contentType.split('/')[1].replace('jpeg', 'jpg');
      const path = `${id}/avatar-${Date.now()}.${ext}`;
      const { error } = await supabase.storage.from('avatars').upload(path, file, { contentType, upsert: true });
      if (error) throw new ApiError(error.message);
      const url = supabase.storage.from('avatars').getPublicUrl(path).data.publicUrl;
      return profiles.update({ avatar_url: url });
    },
    async search(q: string, limit = 20): Promise<ProfileLite[]> {
      const raw = q.trim().replace(/^@/, '').replace(/[%,()\\]/g, '');
      if (raw.length < 2) return [];
      const term = raw.replace(/_/g, '\\_'); // '_' is a LIKE wildcard: escape it so exact usernames match
      const me = await uid();
      return unwrap(await supabase.from('profiles').select(`${LITE}, bio`).ilike('username', `%${term}%`).neq('id', me).limit(limit)) as ProfileLite[];
    },
    async summary(userId: string): Promise<ProfileSummary> {
      return unwrap(await supabase.rpc('get_profile_summary', { p_user_id: userId })) as ProfileSummary;
    },
    async heartbeat() { await supabase.rpc('touch_last_seen'); },
  };

  // ───────────────────────── Movies ─────────────────────────
  const movies = {
    /**
     * Cache a TMDB movie or series (enriching runtime/genres/season counts via details when missing)
     * and return its uuid. The cache is keyed by (tmdb_id, media_type).
     */
    async ensure(m: TmdbMovie): Promise<string> {
      const type: MediaType = m.media_type ?? 'movie';
      let movie = m;
      const needs = m.runtime == null || !m.genres.length || (type === 'tv' && m.number_of_seasons == null);
      if (tmdb && needs) {
        try { movie = { ...m, ...(await tmdb.details(m.tmdb_id, type)), media_type: type }; } catch { /* best effort */ }
      }
      return unwrap(await supabase.rpc('upsert_movie', {
        p_tmdb_id: movie.tmdb_id, p_title: movie.title, p_release_date: movie.release_date,
        p_poster_path: movie.poster_path, p_backdrop_path: movie.backdrop_path,
        p_overview: movie.overview, p_genres: movie.genres, p_runtime: movie.runtime,
        p_media_type: type,
        p_number_of_seasons: type === 'tv' ? movie.number_of_seasons ?? null : null,
        p_number_of_episodes: type === 'tv' ? movie.number_of_episodes ?? null : null,
      })) as string;
    },
  };

  const titles = {
    /** Everything the movie / series page shows from TMDB (one proxied request). */
    async details(tmdbId: number, mediaType: MediaType = 'movie') {
      if (!tmdb) throw new ApiError('Movie service is unavailable right now.');
      return tmdb.full(tmdbId, mediaType, 'IN');
    },
    /** Direct per-platform links (never throws; empty map when unavailable). */
    async watchLinks(d: Pick<TmdbMovie, 'tmdb_id' | 'media_type' | 'title' | 'release_date'>): Promise<WatchLinkMap> {
      if (!tmdb) return { source: 'none', byProvider: {}, byName: {} };
      return tmdb.watchLinks(d.tmdb_id, d.media_type ?? 'movie', d.title, d.release_date ? d.release_date.slice(0, 4) : null);
    },
    /** The signed-in user's relationship to a title: watchlist entry + diary entries. */
    async myStatus(tmdbId: number, mediaType: MediaType = 'movie'): Promise<{ watchlist: { id: string; status: WatchlistStatus } | null; diary: { id: string; watched_on: string | null; rating: number | null }[] }> {
      const me = await uid();
      const [m, d] = await Promise.all([
        supabase.from('movies').select('id').eq('tmdb_id', tmdbId).eq('media_type', mediaType).maybeSingle(),
        supabase.from('watch_history').select('id, watched_on, rating').eq('user_id', me).eq('tmdb_id', tmdbId).eq('media_type', mediaType)
          .order('watched_on', { ascending: false, nullsFirst: false }).order('created_at', { ascending: false }),
      ]);
      const movieRow = unwrap(m) as { id: string } | null;
      const wl = movieRow
        ? (unwrap(await supabase.from('watchlist').select('id, status').eq('user_id', me).eq('movie_id', movieRow.id).limit(1)) as any[])[0]
        : null;
      return { watchlist: wl ? { id: wl.id, status: wl.status } : null, diary: numRatings(unwrap(d) as any[]) };
    },
  };

  // ───────────────────────── Watchlist ─────────────────────────
  const WL_SELECT = `id, user_id, movie_id, media_type, status, recommended_by, recommendation_id, created_at, updated_at,
    movie:movies(${MOVIE}), recommender:profiles!watchlist_recommended_by_fkey(${LITE})`;

  const watchlist = {
    async list(opts: { userId?: string; sort?: WatchlistSort; status?: WatchlistStatus | 'all'; search?: string; mediaType?: MediaFilter } = {}): Promise<WatchlistEntry[]> {
      const userId = opts.userId ?? (await uid());
      let q = supabase.from('watchlist').select(WL_SELECT).eq('user_id', userId);
      if (opts.status && opts.status !== 'all') q = q.eq('status', opts.status);
      if (opts.mediaType && opts.mediaType !== 'all') q = q.eq('media_type', opts.mediaType);
      let rows = unwrap(await q.order('created_at', { ascending: false }).limit(500)) as unknown as WatchlistEntry[];
      if (opts.search?.trim()) {
        const s = opts.search.trim().toLowerCase();
        rows = rows.filter((r) => r.movie.title.toLowerCase().includes(s));
      }
      if (opts.sort === 'title') rows.sort((a, b) => a.movie.title.localeCompare(b.movie.title));
      if (opts.sort === 'release') rows.sort((a, b) => (b.movie.release_date ?? '').localeCompare(a.movie.release_date ?? ''));
      return rows;
    },
    /** titleKey()s ('movie:27205', 'tv:1399') of everything on my watchlist. */
    async titleKeys(): Promise<Set<string>> {
      const id = await uid();
      const rows = unwrap(await supabase.from('watchlist').select('movie:movies(tmdb_id, media_type)').eq('user_id', id)) as any[];
      return new Set(rows.filter((r) => r.movie?.tmdb_id).map((r) => titleKey(r.movie.media_type, r.movie.tmdb_id)));
    },
    /** TMDB ids of the MOVIES on my watchlist (kept for older callers). */
    async tmdbIds(): Promise<Set<number>> {
      const keys = await watchlist.titleKeys();
      return new Set([...keys].filter((k) => k.startsWith('movie:')).map((k) => Number(k.slice(6))));
    },
    async add(m: TmdbMovie, status: WatchlistStatus = 'want_to_watch'): Promise<AddResult> {
      const movieId = await movies.ensure(m);
      return unwrap(await supabase.rpc('add_to_watchlist', { p_movie_id: movieId, p_status: status })) as AddResult;
    },
    async addFromRecommendation(recommendationId: string): Promise<AddResult> {
      return unwrap(await supabase.rpc('add_to_watchlist', { p_movie_id: null, p_status: 'want_to_watch', p_recommendation_id: recommendationId })) as AddResult;
    },
    async setStatus(id: string, status: WatchlistStatus) {
      unwrap(await supabase.from('watchlist').update({ status }).eq('id', id));
    },
    async remove(id: string) { unwrap(await supabase.from('watchlist').delete().eq('id', id)); },
    /**
     * Moves the entry into the diary (atomic RPC). `watched_on`: a date, `null` for "No date",
     * or omitted for today (the RPC's default).
     */
    async markWatched(id: string, opts: WatchOpts = {}): Promise<string> {
      return unwrap(await supabase.rpc('mark_as_watched', {
        p_watchlist_id: id, ...dateParam(opts.watched_on), p_rating: checkRating(opts.rating), p_note: opts.note ?? null,
      })) as string;
    },
  };

  // ───────────────────────── Episodes & Continue Watching ─────────────────────────
  // Writes go through the set_episode_progress RPC (atomic: marks episodes, then puts the series on the
  // watchlist / logs it to the diary once when an ended show is finished). Reads follow the diary's privacy rule.
  const SP_SELECT = `user_id, tmdb_id, movie_id, watched_count, aired_watched, aired_total, last_aired_season, last_aired_episode,
    show_status, state, last_season, last_episode, completed_history_id, last_activity_at, movie:movies(${MOVIE})`;

  async function episodeRows(userId: string, tmdbIds: number[]) {
    const out: { tmdb_id: number; season_number: number; episode_number: number }[] = [];
    if (!tmdbIds.length) return out;
    for (let from = 0; ; from += 1000) {
      const rows = unwrap(await supabase.from('episode_progress').select('tmdb_id, season_number, episode_number')
        .eq('user_id', userId).in('tmdb_id', tmdbIds).order('id').range(from, from + 999)) as any[];
      out.push(...rows);
      if (rows.length < 1000) return out;
    }
  }

  const episodes = {
    /** Watched episode keys ('season:episode') for one show. */
    async watched(tmdbId: number, userId?: string): Promise<Set<string>> {
      return watchedSet(await episodeRows(userId ?? (await uid()), [tmdbId]));
    },
    async progress(tmdbId: number, userId?: string): Promise<SeriesProgress | null> {
      const id = userId ?? (await uid());
      return unwrap(await supabase.from('series_progress').select(SP_SELECT).eq('user_id', id).eq('tmdb_id', tmdbId).maybeSingle()) as unknown as SeriesProgress | null;
    },
    /** Every show a user tracks (RLS: same visibility as their diary). */
    async progressFor(userId?: string): Promise<SeriesProgress[]> {
      const id = userId ?? (await uid());
      return unwrap(await supabase.from('series_progress').select(SP_SELECT).eq('user_id', id)
        .order('last_activity_at', { ascending: false }).limit(500)) as unknown as SeriesProgress[];
    },
    /**
     * Mark (watched=true) or unmark episodes of a series. `airing` comes from TMDB (seasons, last aired, status);
     * `today` is the user's local date, used if this completes an ended show.
     */
    async set(title: TmdbMovie, eps: EpisodeRef[], watched: boolean, airing: ShowAiring, today = todayISO()): Promise<SetEpisodesResult> {
      const movieId = await movies.ensure({ ...title, media_type: 'tv' });
      return unwrap(await supabase.rpc('set_episode_progress', {
        p_movie_id: movieId, p_episodes: eps.map((e) => ({ s: e.season, e: e.episode })), p_watched: watched,
        ...airingParams(airing), p_completed_on: today,
      })) as SetEpisodesResult;
    },
    /** Re-check a tracked show with fresh TMDB numbers (new episodes aired, or it ended). No-op if untracked. */
    async sync(movieId: string, airing: ShowAiring, today = todayISO()): Promise<SetEpisodesResult> {
      return unwrap(await supabase.rpc('set_episode_progress', {
        p_movie_id: movieId, p_episodes: [], p_watched: false, ...airingParams(airing), p_completed_on: today,
      })) as SetEpisodesResult;
    },
  };

  /**
   * "Continue Watching": series in progress (next episode from TMDB's aired episodes) and movies marked
   * "Watching" (watchlist status currently_watching). Most recent activity first; caught-up series last.
   */
  async function continueWatching(): Promise<ContinueItem[]> {
    const me = await uid();
    const [wl, sp] = await Promise.all([
      watchlist.list({ status: 'currently_watching' }),
      unwrap(await supabase.from('series_progress').select(SP_SELECT).eq('user_id', me).in('state', ['watching', 'caught_up'])
        .order('last_activity_at', { ascending: false }).limit(200)) as unknown as SeriesProgress[],
    ]);
    const items: ContinueItem[] = [];
    for (const e of wl) {
      if ((e.movie.media_type ?? 'movie') === 'movie') items.push({ kind: 'movie', movie: e.movie, watchlist_id: e.id, activity: e.updated_at ?? e.created_at });
    }
    const wlByMovie = new Map(wl.map((e) => [e.movie_id, e]));
    const series = new Map<number, { movie: Movie; activity: string; watchlist_id: string | null; progress: SeriesProgress | null }>();
    for (const p of sp) {
      if (!p.movie) continue;
      series.set(p.tmdb_id, { movie: p.movie, activity: p.last_activity_at, watchlist_id: wlByMovie.get(p.movie_id)?.id ?? null, progress: p });
    }
    for (const e of wl) {
      if (e.movie.media_type === 'tv' && !series.has(e.movie.tmdb_id)) series.set(e.movie.tmdb_id, { movie: e.movie, activity: e.updated_at ?? e.created_at, watchlist_id: e.id, progress: null });
    }
    const ids = [...series.keys()];
    const [rows, airings] = await Promise.all([
      episodeRows(me, ids),
      Promise.allSettled(ids.map(async (id) => [id, showAiringFromTmdb(await tmdb!.get(`/tv/${id}`))] as const)),
    ]);
    const byShow = new Map<number, typeof rows>();
    for (const r of rows) { const xs = byShow.get(r.tmdb_id) ?? []; xs.push(r); byShow.set(r.tmdb_id, xs); }
    const airingOf = new Map<number, ShowAiring>();
    for (const a of airings) if (a.status === 'fulfilled') airingOf.set(a.value[0], a.value[1]);
    for (const [id, s] of series) {
      const w = watchedSet(byShow.get(id) ?? []);
      const a = airingOf.get(id);
      if (a) {
        const pr = showProgress(a, w);
        // Finished a show that has since ended → let the RPC log it once and take it off the list.
        if (pr.caughtUp && isEndedStatus(a.status) && s.progress) {
          try { const r = await episodes.sync(s.progress.movie_id, a); if (r.state === 'completed') continue; } catch { /* show it anyway */ }
        }
        items.push({ kind: 'tv', movie: s.movie, watchlist_id: s.watchlist_id, activity: s.activity, next: nextEpisode(a, w),
          watched: pr.watched, aired: pr.aired, caughtUp: pr.caughtUp, status: a.status });
      } else {
        // TMDB unavailable: fall back to the stored counts
        const p = s.progress;
        items.push({ kind: 'tv', movie: s.movie, watchlist_id: s.watchlist_id, activity: s.activity, next: null,
          watched: p?.aired_watched ?? 0, aired: p?.aired_total ?? undefined, caughtUp: p?.state === 'caught_up', status: p?.show_status ?? null });
      }
    }
    return sortContinue(items);
  }

  // ───────────────────────── Diary (watch_history) ─────────────────────────
  const DIARY_SELECT = `id, user_id, movie_id, tmdb_id, media_type, title, poster_path, watched_on, rating, note, recommended_by, created_at,
    movie:movies(genres, runtime, release_date, media_type, number_of_seasons, number_of_episodes), recommender:profiles!watch_history_recommended_by_fkey(${LITE})`;

  const diary = {
    async page(opts: { userId?: string; page?: number; pageSize?: number; search?: string; from?: string; to?: string; ascending?: boolean; mediaType?: MediaFilter } = {}) {
      const userId = opts.userId ?? (await uid());
      const size = opts.pageSize ?? 30; const page = opts.page ?? 0;
      let q = supabase.from('watch_history').select(DIARY_SELECT).eq('user_id', userId);
      if (opts.mediaType && opts.mediaType !== 'all') q = q.eq('media_type', opts.mediaType);
      if (opts.search?.trim()) q = q.ilike('title', `%${opts.search.trim().replace(/[%_]/g, '')}%`);
      if (opts.from) q = q.gte('watched_on', opts.from);
      if (opts.to) q = q.lte('watched_on', opts.to);
      // undated entries (watched_on null) always come after the dated ones, newest logged first
      const rows = unwrap(await q.order('watched_on', { ascending: !!opts.ascending, nullsFirst: false }).order('created_at', { ascending: !!opts.ascending })
        .range(page * size, page * size + size)) as unknown as DiaryEntry[];
      return { items: numRatings(rows.slice(0, size)), page, hasMore: rows.length > size };
    },
    /** Every entry (paged under the hood) — used for statistics and calendar. */
    async all(userId?: string): Promise<DiaryEntry[]> {
      const id = userId ?? (await uid());
      const out: DiaryEntry[] = [];
      for (let from = 0; ; from += 1000) {
        const rows = unwrap(await supabase.from('watch_history').select(DIARY_SELECT).eq('user_id', id)
          .order('watched_on', { ascending: false, nullsFirst: false }).order('created_at', { ascending: false }).order('id')
          .range(from, from + 999)) as unknown as DiaryEntry[];
        out.push(...numRatings(rows));
        if (rows.length < 1000) return out;
      }
    },
    async log(m: TmdbMovie, opts: WatchOpts = {}) {
      const movieId = await movies.ensure(m);
      return unwrap(await supabase.rpc('log_watch', {
        p_movie_id: movieId, ...dateParam(opts.watched_on), p_rating: checkRating(opts.rating), p_note: opts.note ?? null,
      })) as string;
    },
    async rewatch(entry: Pick<DiaryEntry, 'movie_id'>, opts: WatchOpts = {}) {
      return unwrap(await supabase.rpc('log_watch', {
        p_movie_id: entry.movie_id, ...dateParam(opts.watched_on), p_rating: checkRating(opts.rating), p_note: opts.note ?? null,
      })) as string;
    },
    /** `watched_on: null` clears the date ("No date"). */
    async update(id: string, patch: WatchOpts) {
      const p = 'rating' in patch ? { ...patch, rating: checkRating(patch.rating) } : patch;
      unwrap(await supabase.from('watch_history').update(p).eq('id', id));
    },
    async remove(id: string) { unwrap(await supabase.from('watch_history').delete().eq('id', id)); },
  };

  // ───────────────────────── Friends ─────────────────────────
  const FR_SELECT = `id, requester_id, addressee_id, status, created_at,
    requester:profiles!friendships_requester_id_fkey(${LITE}), addressee:profiles!friendships_addressee_id_fkey(${LITE})`;

  const friends = {
    async all() {
      const me = await uid();
      const rows = unwrap(await supabase.from('friendships').select(FR_SELECT).order('created_at', { ascending: false })) as unknown as Friendship[];
      const other = (f: Friendship) => (f.requester_id === me ? f.addressee! : f.requester!);
      return {
        friends: rows.filter((f) => f.status === 'accepted').map((f) => ({ friendship: f, profile: other(f) })),
        received: rows.filter((f) => f.status === 'pending' && f.addressee_id === me).map((f) => ({ friendship: f, profile: f.requester! })),
        sent: rows.filter((f) => f.status === 'pending' && f.requester_id === me).map((f) => ({ friendship: f, profile: f.addressee! })),
      };
    },
    async friendIds(): Promise<string[]> {
      const me = await uid();
      const rows = unwrap(await supabase.from('friendships').select('requester_id, addressee_id').eq('status', 'accepted')) as any[];
      return rows.map((r) => (r.requester_id === me ? r.addressee_id : r.requester_id));
    },
    async request(userId: string) {
      return unwrap(await supabase.rpc('send_friend_request', { p_user_id: userId })) as { status: string; id?: string };
    },
    async respond(friendshipId: string, accept: boolean) {
      unwrap(await supabase.rpc('respond_friend_request', { p_request_id: friendshipId, p_accept: accept }));
    },
    /** Cancel a sent request, or remove a friend. */
    async remove(friendshipId: string) { unwrap(await supabase.from('friendships').delete().eq('id', friendshipId)); },
    /** Friends' recent diary entries — RLS hides anyone whose privacy forbids it. */
    async activity(limit = 20) {
      const ids = await friends.friendIds();
      if (!ids.length) return [] as (DiaryEntry & { user: ProfileLite })[];
      return numRatings(unwrap(await supabase.from('watch_history')
        .select(`id, user_id, movie_id, tmdb_id, media_type, title, poster_path, watched_on, rating, note, created_at, user:profiles!watch_history_user_id_fkey(${LITE})`)
        .in('user_id', ids).order('created_at', { ascending: false }).limit(limit)) as unknown as (DiaryEntry & { user: ProfileLite })[]);
    },
  };

  // ───────────────────────── Recommendations ─────────────────────────
  const recommendations = {
    async received(opts: { pendingOnly?: boolean; limit?: number } = {}): Promise<Recommendation[]> {
      const me = await uid();
      let q = supabase.from('movie_recommendations').select(REC_SELECT).eq('recipient_id', me);
      if (opts.pendingOnly) q = q.is('accepted_at', null);
      return unwrap(await q.order('created_at', { ascending: false }).limit(opts.limit ?? 12)) as unknown as Recommendation[];
    },
    async send(conversationId: string, m: TmdbMovie, message?: string) {
      const movieId = await movies.ensure(m);
      return unwrap(await supabase.rpc('send_recommendation', {
        p_conversation_id: conversationId, p_movie_id: movieId, p_message: message?.trim() || null,
      })) as string;
    },
  };

  // ───────────────────────── Blog posts ─────────────────────────
  // RLS shows a post to the author, and to others according to the author's profile privacy
  // (public → everyone signed in, friends → accepted friends, private → nobody else).
  const BLOG_SELECT = `id, author_id, tmdb_id, media_type, title, poster_path, post_title, body, has_spoilers, created_at, updated_at,
    author:profiles!blog_posts_author_id_fkey(${LITE})`;

  const blogs = {
    async forTitle(tmdbId: number, mediaType: MediaType = 'movie', limit = 50): Promise<BlogPost[]> {
      return unwrap(await supabase.from('blog_posts').select(BLOG_SELECT).eq('tmdb_id', tmdbId).eq('media_type', mediaType)
        .order('created_at', { ascending: false }).limit(limit)) as unknown as BlogPost[];
    },
    async byAuthor(userId: string, limit = 50): Promise<BlogPost[]> {
      return unwrap(await supabase.from('blog_posts').select(BLOG_SELECT).eq('author_id', userId)
        .order('created_at', { ascending: false }).limit(limit)) as unknown as BlogPost[];
    },
    async create(m: Pick<TmdbMovie, 'tmdb_id' | 'title' | 'poster_path' | 'media_type'>, p: { post_title: string; body: string; has_spoilers?: boolean }): Promise<BlogPost> {
      const err = validateBlogPost(p); if (err) throw new ApiError(err);
      const me = await uid();
      return unwrap(await supabase.from('blog_posts').insert({
        author_id: me, tmdb_id: m.tmdb_id, media_type: m.media_type ?? 'movie', title: m.title, poster_path: m.poster_path,
        post_title: p.post_title.trim(), body: p.body.trim(), has_spoilers: !!p.has_spoilers,
      }).select(BLOG_SELECT).single()) as unknown as BlogPost;
    },
    async update(id: string, p: { post_title: string; body: string; has_spoilers?: boolean }): Promise<BlogPost> {
      const err = validateBlogPost(p); if (err) throw new ApiError(err);
      return unwrap(await supabase.from('blog_posts').update({ post_title: p.post_title.trim(), body: p.body.trim(), has_spoilers: !!p.has_spoilers })
        .eq('id', id).select(BLOG_SELECT).single()) as unknown as BlogPost;
    },
    async remove(id: string) { unwrap(await supabase.from('blog_posts').delete().eq('id', id)); },
  };

  // ───────────────────────── "For You" suggestions ─────────────────────────
  const suggestions = {
    /**
     * Seeds = up to 5 recent diary titles — movies or series — (rated ≥ 3.5 first, then unrated).
     * Each seed uses the matching TMDB endpoint (/movie/{id}/recommendations or /tv/{id}/recommendations);
     * the lists are merged and scored, deduplicated by (media_type, id), and watched / watchlisted titles
     * are excluded. No usable history → TMDB trending movies and series, interleaved.
     */
    async forYou(limit = 12): Promise<{ source: 'history' | 'trending'; items: Suggestion[] }> {
      const t = tmdb;
      if (!t) throw new ApiError('Movie service is unavailable right now.');
      const me = await uid();
      const [hist, wl] = await Promise.all([
        supabase.from('watch_history').select('tmdb_id, media_type, title, rating, watched_on, created_at').eq('user_id', me)
          .order('watched_on', { ascending: false, nullsFirst: false }).order('created_at', { ascending: false }).limit(300),
        watchlist.titleKeys(),
      ]);
      const history = unwrap(hist) as { tmdb_id: number; media_type: MediaType | null; title: string; rating: number | null; watched_on: string | null; created_at: string }[];
      const exclude = new Set<string>([...history.map((h) => titleKey(h.media_type, h.tmdb_id)), ...wl]);
      const seeds = pickSeeds(history.map((h) => ({ ...h, media_type: h.media_type ?? 'movie' })), 5);
      if (seeds.length) {
        const lists = await Promise.allSettled(seeds.map(async (seed) => ({ seed, results: await t.recommendations(seed.tmdb_id, seed.media_type) })));
        const ok = lists.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
        const items = mergeSuggestions(ok, exclude, limit);
        if (items.length) return { source: 'history', items };
      }
      const [mv, tv] = await Promise.allSettled([t.trending('movie'), t.trending('tv')]);
      const trending = interleaveTitles([mv.status === 'fulfilled' ? mv.value : [], tv.status === 'fulfilled' ? tv.value : []], exclude, limit);
      if (!trending.length && mv.status === 'rejected') throw mv.reason;
      return { source: 'trending', items: trending.map((m) => ({ ...m, score: 0, because: [] })) };
    },
  };

  // ───────────────────────── Messenger ─────────────────────────
  const MSG_SELECT = `id, conversation_id, sender_id, kind, body, recommendation_id, created_at,
    recommendation:movie_recommendations!messages_recommendation_id_fkey(${REC_SELECT})`;

  const messages = {
    async conversations(): Promise<ConversationSummary[]> {
      const rows = unwrap(await supabase.rpc('get_conversations')) as any[];
      return rows.map((r) => ({ ...r, unread_count: Number(r.unread_count) }));
    },
    async open(otherUserId: string): Promise<string> {
      return unwrap(await supabase.rpc('get_or_create_conversation', { p_other: otherUserId })) as string;
    },
    async members(conversationId: string) {
      return unwrap(await supabase.from('conversation_members')
        .select(`user_id, last_read_at, profile:profiles(${LITE}, last_seen_at)`).eq('conversation_id', conversationId)) as any[];
    },
    /** Newest-first pagination; returns ascending for display. */
    async page(conversationId: string, before?: string, limit = 30) {
      let q = supabase.from('messages').select(MSG_SELECT).eq('conversation_id', conversationId);
      if (before) q = q.lt('created_at', before);
      const rows = unwrap(await q.order('created_at', { ascending: false }).limit(limit + 1)) as unknown as Message[];
      return { items: rows.slice(0, limit).reverse(), hasMore: rows.length > limit };
    },
    async byId(id: string): Promise<Message> {
      return unwrap(await supabase.from('messages').select(MSG_SELECT).eq('id', id).single()) as unknown as Message;
    },
    async send(conversationId: string, body: string): Promise<Message> {
      const text = body.trim();
      if (!text) throw new ApiError('Message is empty');
      if (text.length > 4000) throw new ApiError('Message is too long');
      const me = await uid();
      return unwrap(await supabase.from('messages').insert({ conversation_id: conversationId, sender_id: me, kind: 'text', body: text })
        .select(MSG_SELECT).single()) as unknown as Message;
    },
    async markRead(conversationId: string) { await supabase.rpc('mark_conversation_read', { p_conversation_id: conversationId }); },
    async unreadTotal(): Promise<number> {
      return (await messages.conversations()).reduce((s, c) => s + c.unread_count, 0);
    },
    /** Live messages + read-receipt updates for one conversation. */
    subscribe(conversationId: string, h: { onMessage: (m: Message) => void; onRead?: (userId: string, lastReadAt: string) => void }): RealtimeChannel {
      return supabase.channel(`conv:${conversationId}`)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', filter: `conversation_id=eq.${conversationId}` },
          async (p) => {
            const row = p.new as Message;
            h.onMessage(row.kind === 'recommendation' ? await messages.byId(row.id) : row);
          })
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'conversation_members', filter: `conversation_id=eq.${conversationId}` },
          (p) => h.onRead?.((p.new as any).user_id, (p.new as any).last_read_at))
        .subscribe();
    },
    /** Any new message in any of my conversations (RLS-filtered) — refreshes inbox badges. */
    subscribeInbox(onChange: () => void): RealtimeChannel {
      return supabase.channel(`inbox:${Math.random().toString(36).slice(2)}`)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, onChange)
        .subscribe();
    },
  };

  // ───────────────────────── Presence (online status) ─────────────────────────
  function presence(userId: string, onSync: (online: Set<string>) => void): RealtimeChannel {
    const ch = supabase.channel('online-users', { config: { presence: { key: userId } } });
    ch.on('presence', { event: 'sync' }, () => onSync(new Set(Object.keys(ch.presenceState()))))
      .subscribe(async (status) => { if (status === 'SUBSCRIBED') await ch.track({ at: Date.now() }); });
    return ch;
  }

  // ───────────────────────── Notifications ─────────────────────────
  const notifications = {
    async list(limit = 30): Promise<AppNotification[]> {
      const me = await uid();
      return unwrap(await supabase.from('notifications').select(`*, actor:profiles!notifications_actor_id_fkey(${LITE})`)
        .eq('user_id', me).order('created_at', { ascending: false }).limit(limit)) as unknown as AppNotification[];
    },
    async unreadCount(): Promise<number> {
      const me = await uid();
      const { count, error } = await supabase.from('notifications').select('id', { count: 'exact', head: true }).eq('user_id', me).is('read_at', null);
      if (error) throw new ApiError(error.message);
      return count ?? 0;
    },
    async markRead(id: string) { unwrap(await supabase.from('notifications').update({ read_at: new Date().toISOString() }).eq('id', id)); },
    async markAllRead() {
      const me = await uid();
      unwrap(await supabase.from('notifications').update({ read_at: new Date().toISOString() }).eq('user_id', me).is('read_at', null));
    },
    subscribe(userId: string, onChange: (n?: AppNotification) => void): RealtimeChannel {
      return supabase.channel(`notif:${userId}:${Math.random().toString(36).slice(2)}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'notifications', filter: `user_id=eq.${userId}` },
          (p) => onChange(p.new as AppNotification))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'friendships' }, () => onChange())
        .subscribe();
    },
  };

  return { supabase, tmdb, auth, profiles, movies, titles, watchlist, episodes, continueWatching, diary, friends, recommendations, blogs, suggestions, messages, notifications, presence, uid };
}

export type CineLogApi = ReturnType<typeof createCineLogApi>;

/** Human copy for a notification row (shared so both apps word it identically). */
export function notificationText(n: AppNotification): string {
  const who = n.actor ? `@${n.actor.username}` : 'Someone';
  switch (n.type) {
    case 'friend_request': return `${who} sent you a friend request`;
    case 'friend_accepted': return `${who} accepted your friend request`;
    case 'message': return `${who}: ${n.data?.preview ?? 'sent you a message'}`;
    case 'recommendation': return `${who} recommended ${n.data?.title ?? (n.data?.media_type === 'tv' ? 'a series' : 'a movie')}`;
    case 'recommendation_added': return `${who} added ${n.data?.title ?? 'your recommendation'} to their watchlist`;
  }
}

export function statusLabel(s: WatchlistStatus | 'watched'): string {
  return s === 'want_to_watch' ? 'Want to Watch' : s === 'currently_watching' ? 'Currently Watching' : 'Watched';
}
