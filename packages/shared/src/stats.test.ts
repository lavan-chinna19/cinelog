import { describe, expect, it } from 'vitest';
import { calendarMonth, computeStats, groupByMonth, streaks } from './stats';
import { inRange, parseISODate, rangeStart } from './dates';
import { validatePassword, validateUsername } from './validation';
import { posterUrl } from './tmdb';
import { notificationText } from './api';

const NOW = new Date(2026, 10, 3, 12); // Tue 3 Nov 2026

const rows = [
  { watched_on: '2026-11-03', rating: 5, genres: ['Drama', 'Science Fiction'], runtime: 169 },
  { watched_on: '2026-11-02', rating: 4, genres: ['Drama'], runtime: 120 },
  { watched_on: '2026-11-01', rating: null, genres: ['Comedy'], runtime: 95 },  // Sunday → last week
  { watched_on: '2026-10-15', rating: 3, genres: ['Drama'], runtime: 100 },
  { watched_on: '2026-10-14', rating: 2, genres: ['Horror'], runtime: 90 },
  { watched_on: '2026-10-13', rating: 4, genres: ['Horror'], runtime: 90 },
  { watched_on: '2026-10-12', rating: 4, genres: ['Horror'], runtime: 90 },
  { watched_on: '2025-12-31', rating: 5, genres: ['Drama'], runtime: 110 },
];

describe('date ranges', () => {
  it('weeks start on Monday', () => {
    expect(rangeStart('week', NOW)!.getDate()).toBe(2);
    expect(inRange('2026-11-01', 'week', NOW)).toBe(false);
    expect(inRange('2026-11-02', 'week', NOW)).toBe(true);
  });
  it('parses dates as local calendar days', () => {
    expect(parseISODate('2026-01-01').getDate()).toBe(1);
  });
  it('excludes future dates', () => expect(inRange('2026-11-05', 'month', NOW)).toBe(false));
});

describe('computeStats', () => {
  const s = computeStats(rows, 'all', NOW);
  it('counts by period', () => {
    expect(s.total).toBe(8);
    expect(s.thisWeek).toBe(2);
    expect(s.thisMonth).toBe(3);
    expect(s.thisYear).toBe(7);
  });
  it('averages only rated entries', () => {
    expect(s.ratedCount).toBe(7);
    expect(s.averageRating).toBe(3.9);
  });
  it('ranks genres', () => {
    expect(s.genres[0]).toEqual({ genre: 'Drama', count: 4 });
    expect(s.genres[1]).toEqual({ genre: 'Horror', count: 3 });
  });
  it('builds 12 months of activity ending this month', () => {
    expect(s.monthly).toHaveLength(12);
    expect(s.monthly[11]).toMatchObject({ key: '2026-11', count: 3 });
    expect(s.monthly[10]).toMatchObject({ key: '2026-10', count: 4 });
  });
  it('builds yearly activity', () => {
    expect(s.yearly).toEqual([{ label: '2025', count: 1 }, { label: '2026', count: 7 }]);
  });
  it('scopes genre stats to the range', () => {
    const w = computeStats(rows, 'week', NOW);
    expect(w.genres.map((g) => g.genre)).toEqual(['Drama', 'Science Fiction']);
    expect(w.daily).toHaveLength(7);
    expect(w.daily[0]).toMatchObject({ label: 'Mon', count: 1 });
    expect(w.minutesWatched).toBe(289);
  });
  it('handles an empty diary', () => {
    const e = computeStats([], 'all', NOW);
    expect(e).toMatchObject({ total: 0, averageRating: null, longestStreak: 0, currentStreak: 0 });
  });
});

describe('streaks', () => {
  it('finds longest and current runs', () => {
    expect(streaks(rows.map((r) => r.watched_on), NOW)).toEqual({ longest: 4, current: 3 });
  });
  it('counts multiple watches on one day once', () => {
    expect(streaks(['2026-11-03', '2026-11-03', '2026-11-02'], NOW)).toEqual({ longest: 2, current: 2 });
  });
  it('current streak survives until the day ends', () => {
    expect(streaks(['2026-11-02', '2026-11-01'], NOW).current).toBe(2);
    expect(streaks(['2026-10-30'], NOW).current).toBe(0);
  });
  it('crosses month and year boundaries', () => {
    expect(streaks(['2025-12-31', '2026-01-01', '2026-01-02'], NOW).longest).toBe(3);
  });
});

describe('timeline + calendar', () => {
  it('groups by month in order', () => {
    const g = groupByMonth(rows);
    expect(g.map((x) => x.label)).toEqual(['Nov 2026', 'Oct 2026', 'Dec 2025']);
  });
  it('lays out a Monday-first grid', () => {
    const cells = calendarMonth(rows, 2026, 10); // Nov 2026 starts on Sunday
    expect(cells.slice(0, 6).every((c) => c === null)).toBe(true);
    expect(cells[6]?.day).toBe(1);
    expect(cells.length % 7).toBe(0);
    expect(cells.find((c) => c?.date === '2026-11-03')?.items).toHaveLength(1);
  });
});

describe('validation + helpers', () => {
  it('validates usernames', () => {
    expect(validateUsername('ok_name1')).toBeNull();
    expect(validateUsername('no spaces')).not.toBeNull();
    expect(validateUsername('ab')).not.toBeNull();
  });
  it('validates passwords', () => {
    expect(validatePassword('short1')).not.toBeNull();
    expect(validatePassword('longenough')).not.toBeNull();
    expect(validatePassword('longenough1')).toBeNull();
  });
  it('builds poster urls', () => {
    expect(posterUrl('/x.jpg', 'w185')).toBe('https://image.tmdb.org/t/p/w185/x.jpg');
    expect(posterUrl(null)).toBeNull();
  });
  it('words notifications', () => {
    expect(notificationText({ type: 'recommendation', actor: { id: '1', username: 'ben', avatar_url: null }, data: { title: 'Heat' } } as any))
      .toBe('@ben recommended Heat');
  });
});

// ───────────── Phase 1: half-star ratings, links, suggestions ─────────────
import { formatRating, isValidRating, nextRating, normalizeRating, ratingFromTap, starFill } from './ratings';
import { averageRating, ratingDistribution } from './stats';
import { mergeSuggestions, pickSeeds } from './suggestions';
import { parseWatchProviders, rentOrBuy, resolveWikipediaUrl, wikipediaArticleUrl, wikipediaSearchUrl } from './links';
import { normaliseDetails, normaliseTmdb } from './tmdb';
import { validateBlogPost } from './validation';
import type { TmdbMovie } from './types';

describe('half-star ratings', () => {
  it('validates 0.5–5 in half steps', () => {
    for (const ok of [0.5, 1, 2.5, 4.5, 5]) expect(isValidRating(ok)).toBe(true);
    for (const bad of [0, 0.3, 2.25, 5.5, -1, NaN, '4' as any, null]) expect(isValidRating(bad)).toBe(false);
  });
  it('normalises to the nearest half and clamps', () => {
    expect(normalizeRating(3.74)).toBe(3.5);
    expect(normalizeRating(3.76)).toBe(4);
    expect(normalizeRating('4.5')).toBe(4.5);
    expect(normalizeRating(9)).toBe(5);
    expect(normalizeRating(0.1)).toBe(0.5);
    expect(normalizeRating(null)).toBeNull();
  });
  it('left half of a star gives .5; tapping the same value clears', () => {
    expect(ratingFromTap(4, true)).toBe(3.5);
    expect(ratingFromTap(4, false)).toBe(4);
    expect(ratingFromTap(1, true)).toBe(0.5);
    expect(nextRating(3.5, 3.5)).toBeNull();
    expect(nextRating(3.5, 4)).toBe(4);
    expect(nextRating(null, 0.5)).toBe(0.5);
  });
  it('draws full / half / empty stars', () => {
    expect([1, 2, 3, 4, 5].map((s) => starFill(3.5, s))).toEqual(['full', 'full', 'full', 'half', 'empty']);
    expect([1, 2, 3, 4, 5].map((s) => starFill(null, s))).toEqual(['empty', 'empty', 'empty', 'empty', 'empty']);
    expect(starFill(0.5, 1)).toBe('half');
  });
  it('formats', () => {
    expect(formatRating(4)).toBe('4');
    expect(formatRating(4.5)).toBe('4.5');
    expect(formatRating(null)).toBe('—');
  });
  it('averages half ratings (numbers or numeric strings)', () => {
    expect(averageRating([4.5, 3.5, '5', null])).toBe(4.3);
    expect(averageRating([])).toBeNull();
    const s = computeStats([{ watched_on: '2026-11-03', rating: 4.5 }, { watched_on: '2026-11-02', rating: '3.5' }, { watched_on: '2026-11-02', rating: null }], 'all', NOW);
    expect(s.averageRating).toBe(4);
    expect(s.ratedCount).toBe(2);
  });
  it('buckets the distribution by half star', () => {
    const d = ratingDistribution([0.5, 4.5, 4.5, 5, null]);
    expect(d).toHaveLength(10);
    expect(d[0]).toEqual({ rating: 0.5, count: 1 });
    expect(d[8]).toEqual({ rating: 4.5, count: 2 });
    expect(d[9]).toEqual({ rating: 5, count: 1 });
  });
});

const mv = (id: number, title = `M${id}`, vote = 7): TmdbMovie => ({ tmdb_id: id, title, release_date: null, poster_path: null, backdrop_path: null, overview: null, genres: [], runtime: null, vote_average: vote });

describe('For You suggestions', () => {
  const history = [
    { tmdb_id: 1, title: 'Loved recent', rating: 5, watched_on: '2026-11-20' },
    { tmdb_id: 2, title: 'Disliked', rating: 2, watched_on: '2026-11-19' },
    { tmdb_id: 3, title: 'Unrated', rating: null, watched_on: '2026-11-18' },
    { tmdb_id: 4, title: 'Liked older', rating: '3.5', watched_on: '2026-10-01' },
    { tmdb_id: 1, title: 'Loved recent', rating: 1, watched_on: '2026-01-01' }, // older entry of #1 is ignored
    { tmdb_id: 5, title: 'Liked 2', rating: 4, watched_on: '2026-09-01' },
    { tmdb_id: 6, title: 'Liked 3', rating: 4.5, watched_on: '2026-08-01' },
    { tmdb_id: 7, title: 'Liked 4', rating: 4, watched_on: '2026-07-01' },
  ];
  it('picks up to 5 seeds: liked (≥3.5) most recent first, then unrated, never disliked', () => {
    const seeds = pickSeeds(history, 5);
    expect(seeds.map((s) => s.tmdb_id)).toEqual([1, 4, 5, 6, 7]);
    expect(pickSeeds(history, 10).map((s) => s.tmdb_id)).toEqual([1, 4, 5, 6, 7, 3]);
    expect(seeds[0].weight).toBeGreaterThan(seeds[1].weight);
    expect(pickSeeds([], 5)).toEqual([]);
  });
  it('merges, rewards overlap, excludes watched/watchlisted/seeds and limits', () => {
    const seeds = pickSeeds(history, 3);
    const out = mergeSuggestions([
      { seed: seeds[0], results: [mv(100), mv(101), mv(1), mv(102)] },
      { seed: seeds[1], results: [mv(101), mv(103), mv(200)] },
      { seed: seeds[2], results: [mv(101), mv(100)] },
    ], new Set([200]), 3);
    expect(out.map((s) => s.tmdb_id)).toEqual([101, 100, 103]);
    expect(out[0].because).toEqual(['Loved recent', 'Liked older', 'Liked 2']);
    expect(out.find((s) => s.tmdb_id === 1)).toBeUndefined();
    expect(out.find((s) => s.tmdb_id === 200)).toBeUndefined();
  });
  it('breaks ties with the TMDB score', () => {
    const seed = { tmdb_id: 9, title: 'S', weight: 1, media_type: 'movie' as const };
    const out = mergeSuggestions([{ seed, results: [mv(10, 'A', 5)] }, { seed: { ...seed, tmdb_id: 8 }, results: [mv(11, 'B', 9)] }], new Set(), 12);
    expect(out[0].tmdb_id).toBe(11);
  });
});

describe('links: Wikipedia + watch providers', () => {
  it('builds article and search URLs', () => {
    expect(wikipediaArticleUrl('Inception')).toBe('https://en.wikipedia.org/wiki/Inception');
    expect(wikipediaArticleUrl('Spider-Man: No Way Home')).toBe('https://en.wikipedia.org/wiki/Spider-Man%3A_No_Way_Home');
    expect(wikipediaSearchUrl('Dune', 2021)).toBe('https://en.wikipedia.org/w/index.php?search=Dune%20(2021%20film)');
  });
  it('resolves through Wikidata sitelinks and falls back to search', async () => {
    const fake = async (url: string) => ({ ok: true, json: async () => ({ entities: { Q25188: { sitelinks: { enwiki: { title: 'Inception' } } } }, url }) });
    expect(await resolveWikipediaUrl({ wikidataId: 'Q25188', title: 'Inception', year: 2010 }, fake)).toEqual({ url: 'https://en.wikipedia.org/wiki/Inception', exact: true });
    const none = async () => ({ ok: true, json: async () => ({ entities: { Q1: { sitelinks: {} } } }) });
    expect((await resolveWikipediaUrl({ wikidataId: 'Q1', title: 'X', year: 2020 }, none)).exact).toBe(false);
    expect((await resolveWikipediaUrl({ wikidataId: null, title: 'X', year: 2020 })).url).toContain('search=X%20(2020%20film)');
    const boom = async () => { throw new Error('offline'); };
    expect((await resolveWikipediaUrl({ wikidataId: 'Q5', title: 'Y' }, boom)).exact).toBe(false);
  });
  it('parses the IN region and merges rent/buy', () => {
    const results = {
      US: { flatrate: [{ provider_id: 8, provider_name: 'Netflix', logo_path: '/n.jpg', display_priority: 1 }] },
      IN: {
        link: 'https://www.themoviedb.org/movie/27205/watch?locale=IN',
        flatrate: [{ provider_id: 119, provider_name: 'Prime Video', logo_path: '/p.jpg', display_priority: 2 }, { provider_id: 8, provider_name: 'Netflix', logo_path: '/n.jpg', display_priority: 1 }],
        rent: [{ provider_id: 2, provider_name: 'Apple TV', logo_path: '/a.jpg', display_priority: 3 }],
        buy: [{ provider_id: 2, provider_name: 'Apple TV', logo_path: '/a.jpg', display_priority: 3 }, { provider_id: 3, provider_name: 'Google Play', logo_path: '/g.jpg', display_priority: 4 }],
      },
    };
    const p = parseWatchProviders(results, 'IN')!;
    expect(p.stream.map((x) => x.provider_name)).toEqual(['Netflix', 'Prime Video']);
    expect(rentOrBuy(p)).toEqual([
      { provider_id: 2, provider_name: 'Apple TV', logo_path: '/a.jpg', kinds: ['rent', 'buy'] },
      { provider_id: 3, provider_name: 'Google Play', logo_path: '/g.jpg', kinds: ['buy'] },
    ]);
    expect(parseWatchProviders({ US: results.US }, 'IN')).toBeNull();
    expect(parseWatchProviders({ IN: { link: 'x' } }, 'IN')).toBeNull();
    expect(parseWatchProviders(undefined)).toBeNull();
  });
  it('normalises full movie details (cast, ids, providers)', () => {
    const d = normaliseDetails({
      id: 27205, title: 'Inception', release_date: '2010-07-15', vote_average: 8.4, runtime: 148, genres: [{ id: 28, name: 'Action' }],
      credits: { cast: [{ id: 1, name: 'Leonardo DiCaprio', character: 'Cobb', profile_path: '/l.jpg' }], crew: [{ job: 'Director', name: 'Christopher Nolan' }] },
      external_ids: { imdb_id: 'tt1375666', wikidata_id: 'Q25188' },
      'watch/providers': { results: { IN: { flatrate: [{ provider_id: 8, provider_name: 'Netflix', logo_path: '/n.jpg' }] } } },
    });
    expect(d.genres).toEqual(['Action']);
    expect(d.cast[0]).toEqual({ id: 1, name: 'Leonardo DiCaprio', character: 'Cobb', profile_path: '/l.jpg' });
    expect(d.directors).toEqual(['Christopher Nolan']);
    expect(d.wikidata_id).toBe('Q25188');
    expect(d.providers?.stream[0].provider_name).toBe('Netflix');
    expect(d.vote_average).toBe(8.4);
    expect(d.media_type).toBe('movie');
  });
  it('normalises TV results generically (Phase 2 ready)', () => {
    const t = normaliseTmdb({ id: 1399, name: 'Game of Thrones', first_air_date: '2011-04-17', genre_ids: [] });
    expect(t).toMatchObject({ media_type: 'tv', title: 'Game of Thrones', release_date: '2011-04-17' });
  });
});

describe('blog post validation', () => {
  it('requires a title and body within limits', () => {
    expect(validateBlogPost({ post_title: '  ', body: 'x' })).toMatch(/title/);
    expect(validateBlogPost({ post_title: 't', body: ' ' })).toMatch(/Write/);
    expect(validateBlogPost({ post_title: 'x'.repeat(121), body: 'b' })).toMatch(/120/);
    expect(validateBlogPost({ post_title: 't', body: 'x'.repeat(10001) })).toMatch(/10,000/);
    expect(validateBlogPost({ post_title: 'Great', body: 'Loved it' })).toBeNull();
  });
});
