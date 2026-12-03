import { describe, expect, it } from 'vitest';
import {
  airedEpisodes, airedInSeason, airedTotal, airingFromDetails, airingParams, episodeLabel, epKey, isEndedStatus, isEpisodeAired,
  nextEpisode, seasonProgress, showAiringFromTmdb, showProgress, sortContinue, watchedSet, type ShowAiring,
} from './episodes';
import { normProviderName, providerSearchUrl, resolveProviderLink, type WatchLinkMap } from './links';

// 3 regular seasons (+ specials); season 3 is airing: 4 of 10 episodes out
const show: ShowAiring = {
  seasons: [{ season_number: 0, episode_count: 2 }, { season_number: 1, episode_count: 6 }, { season_number: 2, episode_count: 8 }, { season_number: 3, episode_count: 10 }],
  lastAired: { season: 3, episode: 4 },
  status: 'Returning Series',
};
const set = (...ks: [number, number][]) => new Set(ks.map(([s, e]) => epKey(s, e)));
const range = (s: number, from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => [s, from + i] as [number, number]);

describe('aired counting', () => {
  it('counts past seasons fully, the current season up to the last aired episode, skips specials', () => {
    expect(airedInSeason(show.seasons[0], show.lastAired)).toBe(0);
    expect(airedInSeason(show.seasons[1], show.lastAired)).toBe(6);
    expect(airedInSeason(show.seasons[3], show.lastAired)).toBe(4);
    expect(airedTotal(show)).toBe(18);
  });
  it('nothing aired yet → 0', () => {
    expect(airedTotal({ seasons: [{ season_number: 1, episode_count: 8 }], lastAired: null })).toBe(0);
  });
  it('episode aired by air_date, or (undated) by position vs the last aired episode', () => {
    expect(isEpisodeAired({ season_number: 3, episode_number: 5, air_date: '2026-12-03' }, show.lastAired, '2026-12-03')).toBe(true);
    expect(isEpisodeAired({ season_number: 3, episode_number: 5, air_date: '2026-12-04' }, show.lastAired, '2026-12-03')).toBe(false);
    expect(isEpisodeAired({ season_number: 3, episode_number: 4, air_date: null }, show.lastAired, '2026-12-03')).toBe(true);
    expect(isEpisodeAired({ season_number: 3, episode_number: 5, air_date: null }, show.lastAired, '2026-12-03')).toBe(false);
  });
  it('airedEpisodes lists regular episodes in order', () => {
    const eps = airedEpisodes(show);
    expect(eps.length).toBe(18);
    expect(eps[0]).toEqual({ season: 1, episode: 1 });
    expect(eps.at(-1)).toEqual({ season: 3, episode: 4 });
  });
});

describe('progress', () => {
  it('show progress ignores specials and unaired episodes', () => {
    const w = set(...range(1, 1, 6), [0, 1], [3, 7]);
    const p = showProgress(show, w);
    expect(p).toEqual({ watched: 6, aired: 18, percent: 33, caughtUp: false });
  });
  it('caught up when every aired regular episode is watched', () => {
    const w = set(...range(1, 1, 6), ...range(2, 1, 8), ...range(3, 1, 4));
    expect(showProgress(show, w).caughtUp).toBe(true);
    expect(showProgress(show, w).percent).toBe(100);
  });
  it('season progress from the episode list (aired only)', () => {
    const eps = [1, 2, 3, 4, 5, 6].map((n) => ({ season_number: 3, episode_number: n, air_date: n <= 4 ? '2026-11-0' + n : '2026-12-2' + n }));
    expect(seasonProgress(eps, set([3, 1], [3, 2]), show.lastAired, '2026-12-03')).toEqual({ aired: 4, watched: 2, total: 6, complete: false, counts: true });
    expect(seasonProgress(eps, set(...range(3, 1, 4)), show.lastAired, '2026-12-03').complete).toBe(true);
    const specials = [{ season_number: 0, episode_number: 1, air_date: '2020-01-01' }];
    expect(seasonProgress(specials, set([0, 1]), show.lastAired, '2026-12-03').counts).toBe(false);
  });
});

describe('next episode', () => {
  it('nothing watched → S1E1', () => expect(nextEpisode(show, new Set())).toEqual({ season: 1, episode: 1 }));
  it('continues after the furthest watched episode, across seasons', () => {
    expect(nextEpisode(show, set(...range(1, 1, 6), ...range(2, 1, 4)))).toEqual({ season: 2, episode: 5 });
    expect(nextEpisode(show, set(...range(1, 1, 6)))).toEqual({ season: 2, episode: 1 });
  });
  it('skipped episodes: next after the furthest, then the first gap', () => {
    expect(nextEpisode(show, set([1, 1], [1, 2], [2, 1]))).toEqual({ season: 2, episode: 2 });
    expect(nextEpisode(show, set(...range(1, 2, 6), ...range(2, 1, 8), ...range(3, 1, 4)))).toEqual({ season: 1, episode: 1 });
  });
  it('caught up → null (unaired episodes are not suggested)', () => {
    expect(nextEpisode(show, set(...range(1, 1, 6), ...range(2, 1, 8), ...range(3, 1, 4)))).toBeNull();
  });
  it('labels', () => expect(episodeLabel(2, 5)).toBe('S2 · E5'));
});

describe('show status + TMDB parsing', () => {
  it('ended vs returning', () => {
    expect(isEndedStatus('Ended')).toBe(true);
    expect(isEndedStatus('Canceled')).toBe(true);
    expect(isEndedStatus('Returning Series')).toBe(false);
    expect(isEndedStatus('In Production')).toBe(false);
  });
  it('parses /tv/{id} and details into the same shape', () => {
    const raw = { status: 'Ended', last_episode_to_air: { season_number: 2, episode_number: 9, air_date: '2019-05-19' }, seasons: [{ season_number: 0, episode_count: 1 }, { season_number: 1, episode_count: 10 }, { season_number: 2, episode_count: 9 }] };
    const a = showAiringFromTmdb(raw);
    expect(a.lastAired).toEqual({ season: 2, episode: 9 });
    expect(airedTotal(a)).toBe(19);
    expect(airingParams(a)).toEqual({ p_aired_total: 19, p_last_aired_season: 2, p_last_aired_episode: 9, p_show_status: 'Ended' });
    expect(airingFromDetails({ seasons: raw.seasons, last_episode_to_air: raw.last_episode_to_air, status: 'Ended' })).toEqual(a);
  });
  it('watchedSet from rows', () => expect(watchedSet([{ season_number: 1, episode_number: 2 }]).has('1:2')).toBe(true));
});

describe('continue watching order', () => {
  it('most recent activity first, caught-up series last', () => {
    const xs = sortContinue([
      { id: 'a', activity: '2026-12-01T10:00:00Z' },
      { id: 'b', activity: '2026-12-03T10:00:00Z', caughtUp: true },
      { id: 'c', activity: '2026-12-02T10:00:00Z' },
    ]);
    expect(xs.map((x) => x.id)).toEqual(['c', 'a', 'b']);
  });
});

describe('streaming links', () => {
  const links: WatchLinkMap = { source: 'justwatch', byProvider: { '8': 'https://www.netflix.com/title/70131314' }, byName: { jiohotstar: 'https://www.hotstar.com/in/movies/inception/1971000530' } };
  it('direct link by provider id, then by normalised name', () => {
    expect(resolveProviderLink({ provider_id: 8, provider_name: 'Netflix', logo_path: null }, 'Inception', links, null)).toEqual({ url: 'https://www.netflix.com/title/70131314', kind: 'direct' });
    expect(resolveProviderLink({ provider_id: 9999, provider_name: 'JioHotstar', logo_path: null }, 'Inception', links, null)?.kind).toBe('direct');
  });
  it('falls back to the platform search with the title, then to the TMDB link', () => {
    expect(resolveProviderLink({ provider_id: 237, provider_name: 'Sony Liv', logo_path: null }, 'Scam 1992', links, 'https://tmdb/x')).toEqual({ url: 'https://www.sonyliv.com/search?searchTerm=Scam%201992', kind: 'search' });
    expect(resolveProviderLink({ provider_id: 119, provider_name: 'Amazon Prime Video', logo_path: null }, 'The Boys', null, null)?.url).toBe('https://www.primevideo.com/search?phrase=The%20Boys');
    expect(resolveProviderLink({ provider_id: 1, provider_name: 'Obscure Box', logo_path: null }, 'X', null, 'https://tmdb/x')).toEqual({ url: 'https://tmdb/x', kind: 'tmdb' });
    expect(resolveProviderLink({ provider_id: 1, provider_name: 'Obscure Box', logo_path: null }, 'X', null, null)).toBeNull();
  });
  it('normalises provider names', () => {
    expect(normProviderName('Amazon Prime Video with Ads')).toBe('amazonprimevideo');
    expect(normProviderName('MUBI Amazon Channel')).toBe('mubi');
    expect(providerSearchUrl('ZEE5', 'Paatal Lok')).toBe('https://www.zee5.com/search?q=Paatal%20Lok');
    expect(providerSearchUrl('Apple TV', 'Ted Lasso')).toContain('tv.apple.com/in/search?term=Ted%20Lasso');
    expect(providerSearchUrl('JioHotstar', 'Aspirants')).toContain('hotstar.com');
  });
});
