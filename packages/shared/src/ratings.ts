/** Half-star ratings: 0.5–5 in 0.5 steps (matches the watch_history check constraint). */
export const RATING_MIN = 0.5;
export const RATING_MAX = 5;

export function isValidRating(r: unknown): r is number {
  return typeof r === 'number' && Number.isFinite(r) && r >= RATING_MIN && r <= RATING_MAX && Number.isInteger(r * 2);
}

/** Round any number to the nearest half star inside 0.5–5 (null/NaN → null). */
export function normalizeRating(r: number | string | null | undefined): number | null {
  if (r === null || r === undefined || r === '') return null;
  const n = typeof r === 'string' ? Number(r) : r;
  if (!Number.isFinite(n)) return null;
  return Math.min(RATING_MAX, Math.max(RATING_MIN, Math.round(n * 2) / 2));
}

/** Value for a tap on star `star` (1–5): the left half gives star − 0.5. */
export function ratingFromTap(star: number, leftHalf: boolean): number {
  return leftHalf ? star - 0.5 : star;
}

/** Tapping the value that is already selected clears the rating. */
export function nextRating(current: number | null, tapped: number): number | null {
  return current !== null && Math.abs(current - tapped) < 1e-9 ? null : tapped;
}

/** How star `star` (1–5) is drawn for a rating. */
export function starFill(rating: number | null | undefined, star: number): 'full' | 'half' | 'empty' {
  const r = normalizeRating(rating ?? null) ?? 0;
  if (r >= star) return 'full';
  if (r >= star - 0.5) return 'half';
  return 'empty';
}

/** "4.5", "4", "—". */
export function formatRating(r: number | null | undefined): string {
  const n = normalizeRating(r ?? null);
  return n === null ? '—' : Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/** TMDB vote_average (0–10) → "7.8". */
export function formatTmdbScore(v: number | null | undefined): string | null {
  return typeof v === 'number' && v > 0 ? v.toFixed(1) : null;
}
