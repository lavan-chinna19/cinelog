/** "For You" suggestions: pure seed-picking and merge/score logic (unit tested). */
import type { MediaType, TmdbMovie } from './types';

export interface SeedSource {
  tmdb_id: number;
  title: string;
  rating: number | string | null;
  watched_on: string;
  created_at?: string;
  media_type?: MediaType;
}
export interface Seed { tmdb_id: number; title: string; weight: number; media_type: MediaType }

export const LIKED_THRESHOLD = 3.5;

/**
 * Up to `max` distinct titles to seed recommendations from, most recent first.
 * Titles rated ≥ 3.5 come first; unrated titles fill the gaps; titles rated below 3.5 are never used.
 * A title's latest diary entry decides its rating.
 */
export function pickSeeds(history: SeedSource[], max = 5): Seed[] {
  const sorted = [...history].sort((a, b) =>
    b.watched_on.localeCompare(a.watched_on) || (b.created_at ?? '').localeCompare(a.created_at ?? ''));
  const latest = new Map<string, SeedSource>();
  for (const h of sorted) {
    const key = `${h.media_type ?? 'movie'}:${h.tmdb_id}`;
    if (!latest.has(key)) latest.set(key, h);
  }
  const rows = [...latest.values()];
  const num = (r: SeedSource['rating']) => (r === null || r === undefined || r === '' ? null : Number(r));
  const liked = rows.filter((r) => { const n = num(r.rating); return n !== null && n >= LIKED_THRESHOLD; });
  const unrated = rows.filter((r) => num(r.rating) === null);
  const picked = [...liked, ...unrated].slice(0, max);
  return picked.map((r) => {
    const n = num(r.rating);
    // 5★ → 1.5, 3.5★ → 1.05, unrated → 0.8
    return { tmdb_id: r.tmdb_id, title: r.title, media_type: r.media_type ?? 'movie', weight: n === null ? 0.8 : n * 0.3 };
  });
}

export interface Suggestion extends TmdbMovie { score: number; because: string[] }

/**
 * Merge per-seed recommendation lists into one ranked list.
 * Each appearance adds seed.weight × a rank factor (1 at the top of a list, 0.5 at the bottom),
 * so titles recommended by several seeds rise. TMDB's vote average breaks near-ties.
 * Anything in `exclude` (already watched / on the watchlist / a seed itself) is dropped.
 */
export function mergeSuggestions(
  lists: { seed: Seed; results: TmdbMovie[] }[],
  exclude: Set<number>,
  limit = 12,
): Suggestion[] {
  const map = new Map<number, Suggestion>();
  const seedIds = new Set(lists.map((l) => l.seed.tmdb_id));
  for (const { seed, results } of lists) {
    const n = results.length;
    results.forEach((m, i) => {
      if (exclude.has(m.tmdb_id) || seedIds.has(m.tmdb_id)) return;
      const rankFactor = n > 1 ? 1 - (i / (n - 1)) * 0.5 : 1;
      const add = seed.weight * rankFactor;
      const cur = map.get(m.tmdb_id);
      if (cur) {
        cur.score += add;
        if (!cur.because.includes(seed.title)) cur.because.push(seed.title);
      } else {
        map.set(m.tmdb_id, { ...m, score: add, because: [seed.title] });
      }
    });
  }
  const out = [...map.values()];
  for (const s of out) s.score = Math.round((s.score + (s.vote_average ?? 0) * 0.01) * 1000) / 1000;
  return out.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title)).slice(0, limit);
}
