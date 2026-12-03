// Server-only: direct "watch on <platform>" links for a title, from JustWatch's public GraphQL API
// (the same data TMDB's watch/providers is powered by). Each offer carries standardWebURL, the title's
// own page on the platform. TMDB and JustWatch share provider ids (Netflix 8, Prime Video 119, JioHotstar 2336…).
// Results are cached in memory per server instance; any failure returns an empty map (callers fall back
// to the platform's search page, then the TMDB link).
import { normProviderName, type WatchLinkMap } from '@cinelog/shared';

const ENDPOINT = 'https://apis.justwatch.com/graphql';
const TTL_OK = 12 * 60 * 60 * 1000;   // 12 h
const TTL_MISS = 60 * 60 * 1000;      // 1 h for "not found" / errors
const MAX_ENTRIES = 1000;
const cache = new Map<string, { at: number; ttl: number; value: WatchLinkMap }>();

const QUERY = `query CineLogOffers($country: Country!, $language: Language!, $first: Int!, $filter: TitleFilter) {
  popularTitles(country: $country, first: $first, filter: $filter) {
    edges { node { objectType
      content(country: $country, language: $language) { title originalReleaseYear externalIds { tmdbId } }
      offers(country: $country, platform: WEB) { monetizationType standardWebURL package { packageId clearName technicalName } }
    } }
  }
}`;

const empty = (): WatchLinkMap => ({ source: 'none', byProvider: {}, byName: {} });
const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');
// Prefer subscription/free offers' URLs over rent/buy when a platform has several.
const RANK: Record<string, number> = { FLATRATE: 0, FREE: 1, ADS: 1, RENT: 2, BUY: 3 };

export async function lookupWatchLinks(p: { tmdbId: number; mediaType: 'movie' | 'tv'; title: string; year?: string | null; country?: string }): Promise<WatchLinkMap> {
  const country = (p.country ?? 'IN').toUpperCase();
  const key = `${country}:${p.mediaType}:${p.tmdbId}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < hit.ttl) return hit.value;

  let value = empty();
  let ttl = TTL_MISS;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    const res = await fetch(ENDPOINT, {
      method: 'POST', signal: ctrl.signal, cache: 'no-store',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ query: QUERY, variables: { country, language: 'en', first: 8, filter: { searchQuery: p.title.slice(0, 100), objectTypes: [p.mediaType === 'tv' ? 'SHOW' : 'MOVIE'] } } }),
    }).finally(() => clearTimeout(timer));
    if (res.ok) {
      const json: any = await res.json();
      const nodes: any[] = (json?.data?.popularTitles?.edges ?? []).map((e: any) => e?.node).filter(Boolean);
      const wantType = p.mediaType === 'tv' ? 'SHOW' : 'MOVIE';
      const year = p.year ? Number(p.year) : null;
      // 1) exact TMDB id match; 2) same title (normalised) and year within ±1
      const node = nodes.find((n) => n.objectType === wantType && String(n.content?.externalIds?.tmdbId ?? '') === String(p.tmdbId))
        ?? nodes.find((n) => n.objectType === wantType && norm(n.content?.title ?? '') === norm(p.title)
          && (!year || !n.content?.originalReleaseYear || Math.abs(n.content.originalReleaseYear - year) <= 1));
      if (node) {
        const best = new Map<number, { url: string; rank: number; name: string }>();
        for (const o of node.offers ?? []) {
          const id = Number(o?.package?.packageId);
          const url = typeof o?.standardWebURL === 'string' && /^https:\/\//.test(o.standardWebURL) ? o.standardWebURL : null;
          if (!Number.isInteger(id) || !url) continue;
          const rank = RANK[o.monetizationType] ?? 5;
          const cur = best.get(id);
          if (!cur || rank < cur.rank) best.set(id, { url, rank, name: o.package?.clearName ?? '' });
        }
        value = { source: 'justwatch', byProvider: {}, byName: {} };
        for (const [id, o] of best) {
          value.byProvider[String(id)] = o.url;
          if (o.name) value.byName[normProviderName(o.name)] ??= o.url;
        }
        ttl = best.size ? TTL_OK : TTL_MISS;
      }
    }
  } catch { /* network / timeout / bad JSON → empty map */ }

  if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
  cache.set(key, { at: Date.now(), ttl, value });
  return value;
}
