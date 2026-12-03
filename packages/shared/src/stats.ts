/** Statistics computed from real watch_history rows. Pure functions — unit tested. */
import { inRange, MONTHS, parseISODate, toISODate, type Range } from './dates';

export interface StatsInput {
  /** null = logged without a date: counted in totals / genres / ratings, skipped by date charts + streaks. */
  watched_on: string | null;
  rating: number | string | null;
  genres?: string[] | null;
  runtime?: number | null;
  /** 'tv' rows count as series; missing → movie. */
  media_type?: 'movie' | 'tv' | null;
}

export interface Stats {
  total: number;
  thisWeek: number;
  thisMonth: number;
  thisYear: number;
  averageRating: number | null;
  ratedCount: number;
  /** Diary entries in the selected range, split by type. */
  movies: number;
  series: number;
  /**
   * Minutes of MOVIES watched in range. Series are excluded on purpose: a series diary entry is
   * one series-level log (no episode tracking), so its true watch time isn't known.
   */
  minutesWatched: number;
  genres: { genre: string; count: number }[];
  monthly: { label: string; key: string; count: number }[]; // last 12 months
  yearly: { label: string; count: number }[];
  daily: { label: string; key: string; count: number }[];   // current week / month days
  longestStreak: number;
  currentStreak: number;
}

/** Undated entries are kept only for 'all'. */
export function filterByRange<T extends { watched_on: string | null }>(rows: T[], range: Range, now = new Date()): T[] {
  return rows.filter((r) => inRange(r.watched_on, range, now));
}

export function genreBreakdown(rows: StatsInput[]) {
  const counts = new Map<string, number>();
  for (const r of rows) for (const g of r.genres ?? []) counts.set(g, (counts.get(g) ?? 0) + 1);
  return [...counts.entries()].map(([genre, count]) => ({ genre, count }))
    .sort((a, b) => b.count - a.count || a.genre.localeCompare(b.genre));
}

/** Longest + current run of consecutive calendar days with ≥1 watch. */
export function streaks(dates: (string | null | undefined)[], now = new Date()): { longest: number; current: number } {
  const days = [...new Set(dates.filter((d): d is string => !!d).map((d) => d.slice(0, 10)))].sort();
  if (!days.length) return { longest: 0, current: 0 };
  let longest = 1, run = 1;
  for (let i = 1; i < days.length; i++) {
    const prev = parseISODate(days[i - 1]); prev.setDate(prev.getDate() + 1);
    run = toISODate(prev) === days[i] ? run + 1 : 1;
    longest = Math.max(longest, run);
  }
  // current streak: ends today or yesterday
  const set = new Set(days);
  const cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (!set.has(toISODate(cursor))) cursor.setDate(cursor.getDate() - 1);
  let current = 0;
  while (set.has(toISODate(cursor))) { current++; cursor.setDate(cursor.getDate() - 1); }
  return { longest, current };
}

export function monthlyActivity(rows: StatsInput[], now = new Date(), months = 12) {
  const out: Stats['monthly'] = [];
  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    out.push({ key, label: `${MONTHS[d.getMonth()]}${d.getMonth() === 0 || i === months - 1 ? ` '${String(d.getFullYear()).slice(2)}` : ''}`, count: 0 });
  }
  const idx = new Map(out.map((o, i) => [o.key, i]));
  for (const r of rows) { if (!r.watched_on) continue; const i = idx.get(r.watched_on.slice(0, 7)); if (i !== undefined) out[i].count++; }
  return out;
}

export function yearlyActivity(rows: StatsInput[]) {
  const counts = new Map<string, number>();
  for (const r of rows) { if (!r.watched_on) continue; const y = r.watched_on.slice(0, 4); counts.set(y, (counts.get(y) ?? 0) + 1); }
  return [...counts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([label, count]) => ({ label, count }));
}

/** Per-day counts for the current week (Mon–Sun) or month. */
export function dailyActivity(rows: StatsInput[], range: 'week' | 'month', now = new Date()) {
  const out: Stats['daily'] = [];
  if (range === 'week') {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
    const names = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    for (let i = 0; i < 7; i++) {
      const d = new Date(start); d.setDate(start.getDate() + i);
      out.push({ key: toISODate(d), label: names[i], count: 0 });
    }
  } else {
    const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    for (let i = 1; i <= days; i++) {
      out.push({ key: toISODate(new Date(now.getFullYear(), now.getMonth(), i)), label: String(i), count: 0 });
    }
  }
  const idx = new Map(out.map((o, i) => [o.key, i]));
  for (const r of rows) { if (!r.watched_on) continue; const i = idx.get(r.watched_on.slice(0, 10)); if (i !== undefined) out[i].count++; }
  return out;
}

/** Mean of half-star ratings, rounded to one decimal (null when nothing is rated). */
export function averageRating(ratings: (number | string | null | undefined)[]): number | null {
  const xs = ratings.map((r) => (r === null || r === undefined || r === '' ? NaN : Number(r))).filter((n) => Number.isFinite(n));
  return xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : null;
}

/** Count of ratings per half-star bucket, 0.5 … 5. */
export function ratingDistribution(ratings: (number | null | undefined)[]): { rating: number; count: number }[] {
  const out = Array.from({ length: 10 }, (_, i) => ({ rating: (i + 1) / 2, count: 0 }));
  for (const r of ratings) {
    if (r === null || r === undefined) continue;
    const i = Math.round(Number(r) * 2) - 1;
    if (i >= 0 && i < 10) out[i].count++;
  }
  return out;
}

export function computeStats(all: StatsInput[], range: Range = 'all', now = new Date()): Stats {
  const scoped = filterByRange(all, range, now);
  const rated = scoped.filter((r) => r.rating !== null && r.rating !== undefined && Number.isFinite(Number(r.rating)));
  const { longest, current } = streaks(all.map((r) => r.watched_on), now);
  return {
    total: all.length,
    thisWeek: filterByRange(all, 'week', now).length,
    thisMonth: filterByRange(all, 'month', now).length,
    thisYear: filterByRange(all, 'year', now).length,
    averageRating: averageRating(rated.map((r) => Number(r.rating))),
    ratedCount: rated.length,
    movies: scoped.filter((r) => r.media_type !== 'tv').length,
    series: scoped.filter((r) => r.media_type === 'tv').length,
    minutesWatched: scoped.reduce((s, r) => s + (r.media_type === 'tv' ? 0 : r.runtime ?? 0), 0),
    genres: genreBreakdown(scoped),
    monthly: monthlyActivity(range === 'all' ? all : scoped, now),
    yearly: yearlyActivity(all),
    daily: dailyActivity(scoped, range === 'week' ? 'week' : 'month', now),
    longestStreak: longest,
    currentStreak: current,
  };
}

/** Key + label of the timeline group that holds undated diary entries. */
export const UNDATED_KEY = 'undated';
export const UNDATED_LABEL = 'Undated';

/**
 * Diary order: dated entries newest date first (same day → most recently logged first), then every
 * undated entry, most recently logged first. Matches the DB order
 * `watched_on desc nulls last, created_at desc`. `ascending` flips the dated part only.
 */
export function compareDiary<T extends { watched_on: string | null; created_at?: string | null }>(a: T, b: T, ascending = false): number {
  if (!a.watched_on !== !b.watched_on) return a.watched_on ? -1 : 1; // undated always last
  const dir = ascending ? 1 : -1;
  const byDate = a.watched_on && b.watched_on ? a.watched_on.localeCompare(b.watched_on) * dir : 0;
  const byLogged = (a.created_at ?? '').localeCompare(b.created_at ?? '') * (a.watched_on && ascending ? 1 : -1);
  return byDate || byLogged;
}
export function sortDiary<T extends { watched_on: string | null; created_at?: string | null }>(rows: T[], ascending = false): T[] {
  return [...rows].sort((a, b) => compareDiary(a, b, ascending));
}

/**
 * Group diary entries by "Month YYYY" for timeline views (input in diary order, see sortDiary).
 * Undated entries are collected into one trailing "Undated" group, wherever they appear in the input.
 */
export function groupByMonth<T extends { watched_on: string | null }>(rows: T[]) {
  const groups: { key: string; label: string; items: T[] }[] = [];
  const undated: T[] = [];
  for (const r of rows) {
    if (!r.watched_on) { undated.push(r); continue; }
    const d = parseISODate(r.watched_on);
    const key = r.watched_on.slice(0, 7);
    let g = groups[groups.length - 1];
    if (!g || g.key !== key) { g = { key, label: `${MONTHS[d.getMonth()]} ${d.getFullYear()}`, items: [] }; groups.push(g); }
    g.items.push(r);
  }
  if (undated.length) groups.push({ key: UNDATED_KEY, label: UNDATED_LABEL, items: undated });
  return groups;
}

/** Build a month grid (weeks × 7, Monday first) with entries per day for calendar views. */
/** Calendar grid; undated entries have no day and are left out. */
export function calendarMonth<T extends { watched_on: string | null }>(rows: T[], year: number, month0: number) {
  const first = new Date(year, month0, 1);
  const offset = (first.getDay() + 6) % 7;
  const days = new Date(year, month0 + 1, 0).getDate();
  const byDay = new Map<string, T[]>();
  for (const r of rows) {
    if (!r.watched_on) continue;
    const k = r.watched_on.slice(0, 10);
    byDay.set(k, [...(byDay.get(k) ?? []), r]);
  }
  const cells: ({ date: string; day: number; items: T[] } | null)[] = Array(offset).fill(null);
  for (let d = 1; d <= days; d++) {
    const date = toISODate(new Date(year, month0, d));
    cells.push({ date, day: d, items: byDay.get(date) ?? [] });
  }
  while (cells.length % 7) cells.push(null);
  return cells;
}

/** Most recent watched date among diary entries (undated ones ignored); null when none has a date. */
export function lastWatchedOn(entries: { watched_on: string | null }[]): string | null {
  let best: string | null = null;
  for (const e of entries) if (e.watched_on && (!best || e.watched_on > best)) best = e.watched_on;
  return best;
}
