import { describe, expect, it } from 'vitest';
import { calendarMonth, computeStats, filterByRange, groupByMonth, lastWatchedOn, sortDiary, streaks, UNDATED_KEY } from './stats';
import { formatDate, inMonth, inRange, parseISODate, rangeStart } from './dates';
import { validatePassword, validateUsername } from './validation';
import { posterUrl } from './tmdb';
import { dateParam, notificationText } from './api';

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

// ───────────── Phase 2: TV series ─────────────
import { filterByMedia, mediaLabel, seasonsLabel, seriesStatusLabel, titleHref, titleKey } from './media';
import { interleaveTitles } from './suggestions';
import { isTitleResult } from './tmdb';

const tv = (id: number, title = `S${id}`, vote = 7): TmdbMovie => ({ ...mv(id, title, vote), media_type: 'tv' });

describe('series: identity + helpers', () => {
  it('keys and links include the media type (ids collide)', () => {
    expect(titleKey('tv', 1399)).toBe('tv:1399');
    expect(titleKey(undefined, 1399)).toBe('movie:1399');
    expect(titleHref(1399, 'tv')).toBe('/tv/1399');
    expect(titleHref(27205)).toBe('/movie/27205');
    expect(titleHref(5, null)).toBe('/movie/5');
    expect(mediaLabel('tv')).toBe('Series');
    expect(mediaLabel(undefined)).toBe('Movie');
  });
  it('filters All / Movies / Series (rows without a type are movies)', () => {
    const rows = [{ t: 'movie' as const }, { t: 'tv' as const }, { t: undefined }];
    expect(filterByMedia(rows, 'all', (r) => r.t)).toHaveLength(3);
    expect(filterByMedia(rows, 'movie', (r) => r.t)).toHaveLength(2);
    expect(filterByMedia(rows, 'tv', (r) => r.t)).toEqual([{ t: 'tv' }]);
  });
  it('labels status and seasons', () => {
    expect(seriesStatusLabel('Returning Series')).toBe('Returning');
    expect(seriesStatusLabel('Ended')).toBe('Ended');
    expect(seriesStatusLabel('Canceled')).toBe('Cancelled');
    expect(seriesStatusLabel(null)).toBeNull();
    expect(seasonsLabel(8, 73)).toBe('8 seasons · 73 episodes');
    expect(seasonsLabel(1, 1)).toBe('1 season · 1 episode');
    expect(seasonsLabel(null, null)).toBe('');
  });
});

describe('series: TMDB normalisation', () => {
  it('normalises TV search results (first air date, TV genres, no seasons in search)', () => {
    const t = normaliseTmdb({ id: 1668, name: 'Friends', first_air_date: '1994-09-22', genre_ids: [35, 10765, 99999] }, 'tv');
    expect(t).toMatchObject({ media_type: 'tv', title: 'Friends', release_date: '1994-09-22', genres: ['Comedy', 'Sci-Fi & Fantasy'] });
    expect(t.number_of_seasons).toBeNull();
  });
  it('multi-search keeps only movies and series', () => {
    expect([{ media_type: 'movie' }, { media_type: 'tv' }, { media_type: 'person' }, {}].filter(isTitleResult)).toHaveLength(2);
  });
  it('normalises full series details: status, seasons (specials last), creators, aggregate cast, episode runtime', () => {
    const d = normaliseDetails({
      id: 1399, name: 'Game of Thrones', first_air_date: '2011-04-17', last_air_date: '2019-05-19', status: 'Ended',
      number_of_seasons: 8, number_of_episodes: 73, episode_run_time: [], last_episode_to_air: { runtime: 80 },
      genres: [{ id: 10765, name: 'Sci-Fi & Fantasy' }], created_by: [{ name: 'David Benioff' }, { name: 'D. B. Weiss' }], networks: [{ name: 'HBO' }],
      seasons: [
        { season_number: 0, name: 'Specials', air_date: '2010-12-05', episode_count: 14 },
        { season_number: 2, name: 'Season 2', air_date: '2012-04-01', episode_count: 10 },
        { season_number: 1, name: 'Season 1', air_date: '2011-04-17', episode_count: 10, poster_path: '/s1.jpg' },
      ],
      aggregate_credits: { cast: [{ id: 22970, name: 'Peter Dinklage', profile_path: '/p.jpg', roles: [{ character: 'Tyrion Lannister' }] }] },
      external_ids: { wikidata_id: 'Q23572' },
      'watch/providers': { results: { IN: { flatrate: [{ provider_id: 122, provider_name: 'JioHotstar', logo_path: '/h.jpg' }] } } },
    }, 'tv');
    expect(d.media_type).toBe('tv');
    expect(d.status).toBe('Ended');
    expect(d.number_of_seasons).toBe(8); expect(d.number_of_episodes).toBe(73);
    expect(d.runtime).toBe(80);
    expect(d.creators).toEqual(['David Benioff', 'D. B. Weiss']);
    expect(d.networks).toEqual(['HBO']);
    expect(d.seasons!.map((x) => x.season_number)).toEqual([1, 2, 0]);
    expect(d.seasons![0]).toEqual({ season_number: 1, name: 'Season 1', air_date: '2011-04-17', episode_count: 10, poster_path: '/s1.jpg' });
    expect(d.cast[0]).toEqual({ id: 22970, name: 'Peter Dinklage', character: 'Tyrion Lannister', profile_path: '/p.jpg' });
    expect(d.directors).toEqual([]);
    expect(d.providers?.stream[0].provider_name).toBe('JioHotstar');
  });
  it('movie details carry no series fields', () => {
    const d = normaliseDetails({ id: 1, title: 'X', runtime: 100 }, 'movie');
    expect(d.seasons).toBeUndefined(); expect(d.runtime).toBe(100);
  });
  it('Wikipedia fallback for a series searches "<name> (TV series)"', async () => {
    expect((await resolveWikipediaUrl({ wikidataId: null, title: 'Panchayat', mediaType: 'tv' })).url).toBe('https://en.wikipedia.org/w/index.php?search=Panchayat%20(TV%20series)');
  });
});

describe('series: For You mixes movies and series', () => {
  it('seeds can be series; results dedupe by (media_type, id), so movie 1399 ≠ series 1399', () => {
    const seeds = pickSeeds([
      { tmdb_id: 1396, media_type: 'tv', title: 'Breaking Bad', rating: 5, watched_on: '2026-11-20' },
      { tmdb_id: 1396, media_type: 'movie', title: 'Some movie 1396', rating: 4, watched_on: '2026-11-19' },
    ], 5);
    expect(seeds.map((s) => `${s.media_type}:${s.tmdb_id}`)).toEqual(['tv:1396', 'movie:1396']);
    const out = mergeSuggestions([
      { seed: seeds[0], results: [tv(1399, 'Game of Thrones'), tv(60059, 'Better Call Saul'), mv(1396)] },
      { seed: seeds[1], results: [mv(1399, 'Movie 1399'), tv(60059, 'Better Call Saul')] },
    ], new Set(['tv:1399']), 12);
    expect(out.map((s) => titleKey(s.media_type, s.tmdb_id))).toEqual(['tv:60059', 'movie:1399']);
    expect(out[0].because).toEqual(['Breaking Bad', 'Some movie 1396']);
    // movie 1396 is a seed → excluded; series 1399 excluded; movie 1399 kept
  });
  it('a bare number in exclude still means a movie (older callers)', () => {
    const seed = { tmdb_id: 9, title: 'S', weight: 1, media_type: 'movie' as const };
    const out = mergeSuggestions([{ seed, results: [mv(10), tv(10)] }], new Set([10]), 12);
    expect(out.map((s) => s.media_type)).toEqual(['tv']);
  });
  it('trending fallback interleaves movies and series without duplicates', () => {
    const out = interleaveTitles([[mv(1), mv(2), mv(3)], [tv(1), tv(5)]], new Set(['movie:2']), 4);
    expect(out.map((m) => titleKey(m.media_type, m.tmdb_id))).toEqual(['movie:1', 'tv:1', 'tv:5', 'movie:3']);
  });
});

describe('series: stats split', () => {
  it('counts movies vs series and leaves series out of time watched', () => {
    const s = computeStats([
      { watched_on: '2026-11-03', rating: 4, runtime: 120, media_type: 'movie' },
      { watched_on: '2026-11-02', rating: 5, runtime: 50, media_type: 'tv' },
      { watched_on: '2026-11-01', rating: null, runtime: 90 },
    ], 'all', NOW);
    expect(s.movies).toBe(2); expect(s.series).toBe(1); expect(s.total).toBe(3);
    expect(s.minutesWatched).toBe(210);
  });
});

describe('optional watched date (undated diary entries)', () => {
  const withUndated = [
    ...rows,
    { watched_on: null, rating: 3, genres: ['Drama'], runtime: 100 },
    { watched_on: null, rating: null, genres: ['Comedy'], runtime: 80, media_type: 'tv' as const },
  ];
  it('totals, genres, ratings and type split include undated entries', () => {
    const s = computeStats(withUndated, 'all', NOW);
    expect(s.total).toBe(10);
    expect(s.ratedCount).toBe(8);
    expect(s.genres[0]).toEqual({ genre: 'Drama', count: 5 });
    expect(s.series).toBe(1); expect(s.movies).toBe(9);
    expect(s.minutesWatched).toBe(864 + 100); // undated movie counted, undated series not
  });
  it('week / month / year counts and date charts skip undated entries', () => {
    const s = computeStats(withUndated, 'all', NOW);
    expect([s.thisWeek, s.thisMonth, s.thisYear]).toEqual([2, 3, 7]);
    expect(s.monthly.reduce((n, m) => n + m.count, 0)).toBe(8); // all 8 dated rows fall in Dec '25–Nov '26; the 2 undated are skipped
    expect(s.yearly).toEqual([{ label: '2025', count: 1 }, { label: '2026', count: 7 }]);
    expect(s.daily.reduce((n, d) => n + d.count, 0)).toBe(3);
    expect([s.longestStreak, s.currentStreak]).toEqual([4, 3]);
    const w = computeStats(withUndated, 'week', NOW);
    expect(w.genres.map((g) => g.genre)).toEqual(['Drama', 'Science Fiction']);
  });
  it('ranges and months never contain an undated entry, all-time does', () => {
    expect(inRange(null, 'week', NOW)).toBe(false);
    expect(inRange(null, 'year', NOW)).toBe(false);
    expect(inRange(null, 'all', NOW)).toBe(true);
    expect(inMonth(null, 2026, 11)).toBe(false);
    expect(filterByRange(withUndated, 'all', NOW)).toHaveLength(10);
    expect(streaks([null, undefined, '2026-11-03'], NOW)).toEqual({ longest: 1, current: 1 });
  });
  it('shows "No date" for an undated entry', () => {
    expect(formatDate(null)).toBe('No date');
    expect(formatDate(undefined)).toBe('No date');
    expect(formatDate('2026-11-03')).toBe('3 Nov 2026');
  });
  const diary = [
    { id: 'u-old', watched_on: null, created_at: '2026-11-01T10:00:00Z' },
    { id: 'd1-a', watched_on: '2026-11-03', created_at: '2026-11-03T09:00:00Z' },
    { id: 'u-new', watched_on: null, created_at: '2026-11-04T10:00:00Z' },
    { id: 'd2', watched_on: '2026-10-01', created_at: '2026-11-05T10:00:00Z' },
    { id: 'd1-b', watched_on: '2026-11-03', created_at: '2026-11-03T21:00:00Z' },
  ];
  it('sorts dated by date desc (same day → latest logged), then undated by logged time desc', () => {
    expect(sortDiary(diary).map((e) => e.id)).toEqual(['d1-b', 'd1-a', 'd2', 'u-new', 'u-old']);
  });
  it('ascending flips dated entries only; undated stay last, newest logged first', () => {
    expect(sortDiary(diary, true).map((e) => e.id)).toEqual(['d2', 'd1-a', 'd1-b', 'u-new', 'u-old']);
  });
  it('timeline puts undated entries in one trailing "Undated" group', () => {
    const g = groupByMonth(sortDiary(diary));
    expect(g.map((x) => x.label)).toEqual(['Nov 2026', 'Oct 2026', 'Undated']);
    expect(g[2].key).toBe(UNDATED_KEY);
    expect(g[2].items.map((e) => e.id)).toEqual(['u-new', 'u-old']);
    // even when undated rows are interleaved in the input
    expect(groupByMonth(diary).at(-1)!.items.map((e) => e.id)).toEqual(['u-old', 'u-new']);
    expect(groupByMonth([{ watched_on: '2026-11-03' }]).map((x) => x.label)).toEqual(['Nov 2026']);
  });
  it('calendar ignores undated entries', () => {
    const cells = calendarMonth(diary, 2026, 10);
    expect(cells.filter(Boolean).reduce((n, c) => n + c!.items.length, 0)).toBe(2);
  });
  it('For You uses the logged time as recency for undated entries', () => {
    const seeds = pickSeeds([
      { tmdb_id: 1, title: 'Dated old', rating: 5, watched_on: '2026-10-01', created_at: '2026-10-01T10:00:00Z' },
      { tmdb_id: 2, title: 'Undated, logged recently', rating: 4, watched_on: null, created_at: '2026-11-20T10:00:00Z' },
      { tmdb_id: 3, title: 'Dated recent', rating: 4, watched_on: '2026-11-10', created_at: '2026-11-10T10:00:00Z' },
      { tmdb_id: 4, title: 'Undated, no created_at', rating: null, watched_on: null },
    ], 5);
    expect(seeds.map((s) => s.tmdb_id)).toEqual([2, 3, 1, 4]);
  });
  it('the latest diary entry of a title decides its rating even when undated', () => {
    const seeds = pickSeeds([
      { tmdb_id: 9, title: 'X', rating: 5, watched_on: '2026-09-01', created_at: '2026-09-01T10:00:00Z' },
      { tmdb_id: 9, title: 'X', rating: 2, watched_on: null, created_at: '2026-11-25T10:00:00Z' },
    ], 5);
    expect(seeds).toEqual([]);
  });
  it('dateParam: omitted → RPC default (today), null → explicit null, date → date, bad format rejected', () => {
    expect(dateParam(undefined)).toEqual({});
    expect(dateParam(null)).toEqual({ p_watched_on: null });
    expect(dateParam('2026-11-03')).toEqual({ p_watched_on: '2026-11-03' });
    expect(() => dateParam('3/11/2026')).toThrow();
  });
  it('last watched date ignores undated entries', () => {
    expect(lastWatchedOn(diary)).toBe('2026-11-03');
    expect(lastWatchedOn([{ watched_on: null }])).toBeNull();
    expect(lastWatchedOn([])).toBeNull();
  });
});
