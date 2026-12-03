/** "For You" suggestions: pure seed-picking and merge/score logic (unit tested). */
import type { MediaType, TmdbMovie } from './types';
import { titleKey } from './media';

export interface SeedSource {
  tmdb_id: number;
  title: string;
  rating: number | string | null;
  /** null = logged without a date; recency then falls back to created_at. */
  watched_on: string | null;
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
  // Recency = the watched date, or (for an undated entry) the day it was logged.
  const when = (h: SeedSource) => h.watched_on ?? (h.created_at ?? '').slice(0, 10);
  const sorted = [...history].sort((a, b) =>
    when(b).localeCompare(when(a)) || (b.created_at ?? '').localeCompare(a.created_at ?? ''));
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
 * Merge per-seed recommendation lists into one ranked list. Seeds and results may be movies or
 * series; titles are identified by (media_type, tmdb_id) because TMDB movie and TV ids collide.
 * Each appearance adds seed.weight × a rank factor (1 at the top of a list, 0.5 at the bottom),
 * so titles recommended by several seeds rise. TMDB's vote average breaks near-ties.
 * Anything in `exclude` (already watched / on the watchlist / a seed itself) is dropped.
 * `exclude` holds titleKey()s ('tv:1399'); a bare number means a movie (older callers).
 */
export function mergeSuggestions(
  lists: { seed: Seed; results: TmdbMovie[] }[],
  exclude: Set<string | number>,
  limit = 12,
): Suggestion[] {
  const map = new Map<string, Suggestion>();
  const seedKeys = new Set(lists.map((l) => titleKey(l.seed.media_type, l.seed.tmdb_id)));
  const excluded = (m: TmdbMovie) => {
    const type = m.media_type ?? 'movie';
    return exclude.has(titleKey(type, m.tmdb_id)) || (type === 'movie' && exclude.has(m.tmdb_id));
  };
  for (const { seed, results } of lists) {
    const n = results.length;
    results.forEach((m, i) => {
      const key = titleKey(m.media_type, m.tmdb_id);
      if (excluded(m) || seedKeys.has(key)) return;
      const rankFactor = n > 1 ? 1 - (i / (n - 1)) * 0.5 : 1;
      const add = seed.weight * rankFactor;
      const cur = map.get(key);
      if (cur) {
        cur.score += add;
        if (!cur.because.includes(seed.title)) cur.because.push(seed.title);
      } else {
        map.set(key, { ...m, media_type: m.media_type ?? 'movie', score: add, because: [seed.title] });
      }
    });
  }
  const out = [...map.values()];
  for (const s of out) s.score = Math.round((s.score + (s.vote_average ?? 0) * 0.01) * 1000) / 1000;
  return out.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title)).slice(0, limit);
}

/** Interleave lists (a1, b1, a2, b2, …) dropping duplicate titles — used to mix movie + series trending. */
export function interleaveTitles(lists: TmdbMovie[][], exclude: Set<string> = new Set(), limit = 12): TmdbMovie[] {
  const out: TmdbMovie[] = []; const seen = new Set(exclude);
  for (let i = 0; out.length < limit && lists.some((l) => i < l.length); i++) {
    for (const l of lists) {
      const m = l[i]; if (!m) continue;
      const k = titleKey(m.media_type, m.tmdb_id);
      if (seen.has(k)) continue;
      seen.add(k); out.push(m);
      if (out.length >= limit) break;
    }
  }
  return out;
}
