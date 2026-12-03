/**
 * Episode / season progress maths shared by web and mobile (pure, unit tested).
 *
 * Rules
 *   - Season 0 ("Specials") is shown and can be ticked, but never counts toward progress or completion.
 *   - Only AIRED episodes count. On a season list an episode is aired when its air_date <= today;
 *     an episode without an air_date counts as aired when it is at or before TMDB's last_episode_to_air.
 *   - Show-level totals (no per-season fetch needed) use TMDB's seasons[].episode_count capped by
 *     last_episode_to_air: seasons before it count fully, its season up to its episode number, later ones 0.
 */
export interface EpisodeRef { season: number; episode: number }
export interface SeasonCount { season_number: number; episode_count: number }
export interface SeasonEpisode { season_number: number; episode_number: number; air_date: string | null; name?: string | null }

/** What the progress maths needs about a show (from TMDB /tv/{id}). */
export interface ShowAiring {
  seasons: SeasonCount[];
  lastAired: EpisodeRef | null;
  /** TMDB status: "Returning Series", "Ended", "Canceled", "In Production"… */
  status: string | null;
}

export const epKey = (season: number, episode: number) => `${season}:${episode}`;

/** "S2 · E5" */
export const episodeLabel = (season: number, episode: number) => `S${season} · E${episode}`;

export function isEndedStatus(status: string | null | undefined): boolean {
  return status === 'Ended' || status === 'Canceled' || status === 'Cancelled';
}

const cmp = (a: EpisodeRef, b: EpisodeRef) => a.season - b.season || a.episode - b.episode;

/** TMDB /tv/{id} JSON → ShowAiring. */
export function showAiringFromTmdb(r: any): ShowAiring {
  const last = r?.last_episode_to_air;
  return {
    seasons: (Array.isArray(r?.seasons) ? r.seasons : [])
      .map((s: any) => ({ season_number: Number(s.season_number), episode_count: Number(s.episode_count) || 0 }))
      .filter((s: SeasonCount) => Number.isInteger(s.season_number)),
    lastAired: last && Number.isInteger(last.season_number) && Number.isInteger(last.episode_number)
      ? { season: last.season_number, episode: last.episode_number } : null,
    status: r?.status || null,
  };
}

/** Aired regular episodes in one season (show-level estimate, see header). */
export function airedInSeason(s: SeasonCount, lastAired: EpisodeRef | null): number {
  if (s.season_number <= 0 || !lastAired) return 0;
  if (s.season_number < lastAired.season) return s.episode_count;
  if (s.season_number === lastAired.season) return Math.min(s.episode_count || lastAired.episode, lastAired.episode);
  return 0;
}

/** Aired regular-season episodes of the whole show. */
export function airedTotal(a: Pick<ShowAiring, 'seasons' | 'lastAired'>): number {
  return a.seasons.reduce((n, s) => n + airedInSeason(s, a.lastAired), 0);
}

/** Is this episode aired? air_date <= today, else (no date) at or before the last aired episode. */
export function isEpisodeAired(ep: SeasonEpisode, lastAired: EpisodeRef | null, today: string): boolean {
  if (ep.air_date) return ep.air_date.slice(0, 10) <= today;
  return !!lastAired && cmp({ season: ep.season_number, episode: ep.episode_number }, lastAired) <= 0;
}

/** Keys of watched episodes → set (accepts rows from episode_progress). */
export function watchedSet(rows: { season_number: number; episode_number: number }[]): Set<string> {
  return new Set(rows.map((r) => epKey(r.season_number, r.episode_number)));
}

/** Progress of one expanded season (its episode list). Specials report counts but `counts: false`. */
export function seasonProgress(episodes: SeasonEpisode[], watched: Set<string>, lastAired: EpisodeRef | null, today: string) {
  const aired = episodes.filter((e) => isEpisodeAired(e, lastAired, today));
  const watchedAired = aired.filter((e) => watched.has(epKey(e.season_number, e.episode_number))).length;
  const seasonNumber = episodes[0]?.season_number ?? 0;
  return { aired: aired.length, watched: watchedAired, total: episodes.length, complete: aired.length > 0 && watchedAired >= aired.length, counts: seasonNumber > 0 };
}

/** Whole-show progress: aired regular episodes watched / aired regular episodes. */
export function showProgress(a: Pick<ShowAiring, 'seasons' | 'lastAired'>, watched: Set<string>) {
  const aired = airedTotal(a);
  let w = 0;
  for (const k of watched) {
    const [s, e] = k.split(':').map(Number);
    if (s > 0 && a.lastAired && cmp({ season: s, episode: e }, a.lastAired) <= 0) {
      const season = a.seasons.find((x) => x.season_number === s);
      if (season && e <= airedInSeason(season, a.lastAired)) w++;
    }
  }
  return { watched: w, aired, percent: aired ? Math.round((w / aired) * 100) : 0, caughtUp: aired > 0 && w >= aired };
}

/** Every aired regular episode, in order. */
export function airedEpisodes(a: Pick<ShowAiring, 'seasons' | 'lastAired'>): EpisodeRef[] {
  const out: EpisodeRef[] = [];
  for (const s of [...a.seasons].filter((x) => x.season_number > 0).sort((x, y) => x.season_number - y.season_number)) {
    const n = airedInSeason(s, a.lastAired);
    for (let e = 1; e <= n; e++) out.push({ season: s.season_number, episode: e });
  }
  return out;
}

/**
 * Next episode to watch: the first aired, unwatched regular episode AFTER the furthest one watched;
 * if everything after it is watched but there is an earlier gap, the first gap. null = caught up / nothing aired.
 */
export function nextEpisode(a: Pick<ShowAiring, 'seasons' | 'lastAired'>, watched: Set<string>): EpisodeRef | null {
  const eps = airedEpisodes(a);
  if (!eps.length) return null;
  let furthest = -1;
  eps.forEach((e, i) => { if (watched.has(epKey(e.season, e.episode))) furthest = i; });
  for (let i = furthest + 1; i < eps.length; i++) if (!watched.has(epKey(eps[i].season, eps[i].episode))) return eps[i];
  for (let i = 0; i < eps.length; i++) if (!watched.has(epKey(eps[i].season, eps[i].episode))) return eps[i];
  return null;
}

/** Everything the episode RPC wants to know about airing (sent with every write). */
export function airingParams(a: ShowAiring) {
  return {
    p_aired_total: airedTotal(a),
    p_last_aired_season: a.lastAired?.season ?? null,
    p_last_aired_episode: a.lastAired?.episode ?? null,
    p_show_status: a.status,
  };
}

/** Most recent first; items with nothing left to watch (caught up) after the rest. */
export function sortContinue<T extends { activity: string; caughtUp?: boolean }>(items: T[]): T[] {
  return [...items].sort((x, y) => Number(!!x.caughtUp) - Number(!!y.caughtUp) || y.activity.localeCompare(x.activity));
}

/** ShowAiring from the series page's details (MovieDetails). */
export function airingFromDetails(d: { seasons?: SeasonCount[] | null; last_episode_to_air?: { season_number: number; episode_number: number } | null; status?: string | null }): ShowAiring {
  const le = d.last_episode_to_air;
  return {
    seasons: (d.seasons ?? []).map((s) => ({ season_number: s.season_number, episode_count: s.episode_count })),
    lastAired: le ? { season: le.season_number, episode: le.episode_number } : null,
    status: d.status ?? null,
  };
}
