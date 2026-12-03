/** Outbound links: Wikipedia (via Wikidata) and watch-provider helpers. Pure + fetch-injectable. */
import type { MediaType, WatchProvider, WatchProviders } from './types';

export function wikipediaArticleUrl(title: string): string {
  return `https://en.wikipedia.org/wiki/${encodeURIComponent(title.trim().replace(/ /g, '_')).replace(/%2F/g, '/')}`;
}

/** Fallback when Wikidata has no English article: a Wikipedia search for "<title> (<year> film)". */
export function wikipediaSearchUrl(title: string, year?: string | number | null, mediaType: MediaType = 'movie'): string {
  const kind = mediaType === 'tv' ? 'TV series' : 'film';
  const q = year ? `${title} (${year} ${kind})` : `${title} (${kind})`;
  return `https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(q)}`;
}

type FetchLike = (url: string) => Promise<{ ok: boolean; json(): Promise<any> }>;

/**
 * Resolve the English Wikipedia article through Wikidata sitelinks (enwiki).
 * Falls back to a Wikipedia search URL when there is no Wikidata id, no enwiki link, or the call fails.
 */
export async function resolveWikipediaUrl(
  p: { wikidataId: string | null | undefined; title: string; year?: string | number | null; mediaType?: MediaType },
  fetchFn: FetchLike = (u) => fetch(u),
): Promise<{ url: string; exact: boolean }> {
  const fallback = { url: wikipediaSearchUrl(p.title, p.year, p.mediaType), exact: false };
  const id = p.wikidataId?.trim();
  if (!id || !/^Q\d+$/.test(id)) return fallback;
  try {
    const res = await fetchFn(`https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${id}&props=sitelinks&sitefilter=enwiki&format=json&origin=*`);
    if (!res.ok) return fallback;
    const data = await res.json();
    const title: string | undefined = data?.entities?.[id]?.sitelinks?.enwiki?.title;
    return title ? { url: wikipediaArticleUrl(title), exact: true } : fallback;
  } catch {
    return fallback;
  }
}

/** Pick one region out of TMDB /watch/providers results. null when the region has nothing. */
export function parseWatchProviders(results: Record<string, any> | null | undefined, region = 'IN'): WatchProviders | null {
  const r = results?.[region];
  if (!r) return null;
  const list = (xs: any): WatchProvider[] => (Array.isArray(xs) ? xs : [])
    .slice().sort((a: any, b: any) => (a.display_priority ?? 99) - (b.display_priority ?? 99))
    .map((x: any) => ({ provider_id: x.provider_id, provider_name: x.provider_name, logo_path: x.logo_path ?? null }));
  const out: WatchProviders = { region, link: r.link ?? null, stream: list(r.flatrate), rent: list(r.rent), buy: list(r.buy), free: [...list(r.free), ...list(r.ads)] };
  return out.stream.length || out.rent.length || out.buy.length || out.free.length ? out : null;
}

/** Rent and buy merged into one row (a provider offering both appears once). */
export function rentOrBuy(p: WatchProviders): (WatchProvider & { kinds: ('rent' | 'buy')[] })[] {
  const map = new Map<number, WatchProvider & { kinds: ('rent' | 'buy')[] }>();
  for (const [kind, xs] of [['rent', p.rent], ['buy', p.buy]] as const) {
    for (const x of xs) {
      const cur = map.get(x.provider_id);
      if (cur) { if (!cur.kinds.includes(kind)) cur.kinds.push(kind); } else map.set(x.provider_id, { ...x, kinds: [kind] });
    }
  }
  return [...map.values()];
}

// ───────────────────────── Direct streaming links ─────────────────────────
/**
 * Deep links per provider for one title, looked up server-side (JustWatch offers' standardWebURL,
 * matched by TMDB id). Keys: TMDB/JustWatch provider id (they share ids) and a normalised name.
 */
export interface WatchLinkMap {
  source: 'justwatch' | 'none';
  byProvider: Record<string, string>;
  byName: Record<string, string>;
}
export type ProviderLinkKind = 'direct' | 'search' | 'tmdb';
export interface ProviderLink { url: string; kind: ProviderLinkKind }

/** "Amazon Prime Video with Ads" → "amazonprimevideo"; "JioHotstar" → "jiohotstar". */
export function normProviderName(name: string): string {
  return name.toLowerCase().replace(/with ads|standard with ads|basic with ads/g, '').replace(/[^a-z0-9]/g, '')
    .replace(/(amazonchannel|applechannel|appletvchannel)$/g, '');
}

/** Platform search pages (the title pre-filled), used when there is no direct link. Matched by name. */
const SEARCH: { re: RegExp; url: (q: string) => string }[] = [
  { re: /netflix/, url: (q) => `https://www.netflix.com/search?q=${q}` },
  { re: /amazon|primevideo/, url: (q) => `https://www.primevideo.com/search?phrase=${q}` },
  { re: /jiohotstar|hotstar|disney|jiocinema/, url: (q) => `https://www.hotstar.com/in/explore?search_query=${q}` },
  { re: /sonyliv/, url: (q) => `https://www.sonyliv.com/search?searchTerm=${q}` },
  { re: /zee5/, url: (q) => `https://www.zee5.com/search?q=${q}` },
  { re: /appletv|itunes|apple/, url: (q) => `https://tv.apple.com/in/search?term=${q}` },
  { re: /youtube/, url: (q) => `https://www.youtube.com/results?search_query=${q}` },
  { re: /googleplay/, url: (q) => `https://play.google.com/store/search?q=${q}&c=movies` },
  { re: /mxplayer/, url: (q) => `https://www.mxplayer.in/search?q=${q}` },
  { re: /^aha/, url: (q) => `https://www.aha.video/search?q=${q}` },
  { re: /sunnxt/, url: (q) => `https://www.sunnxt.com/search?q=${q}` },
  { re: /crunchyroll/, url: (q) => `https://www.crunchyroll.com/search?q=${q}` },
  { re: /mubi/, url: (q) => `https://mubi.com/en/in/search/films?query=${q}` },
  { re: /hoichoi/, url: (q) => `https://www.hoichoi.tv/search?q=${q}` },
];

/** The platform's own search URL for a title, or null when we don't know the platform. */
export function providerSearchUrl(providerName: string, title: string): string | null {
  const n = normProviderName(providerName);
  const hit = SEARCH.find((s) => s.re.test(n));
  return hit ? hit.url(encodeURIComponent(title.trim())) : null;
}

/**
 * Where a provider logo should go: the title's own page on the platform (direct), else the platform's
 * search for the title, else the TMDB/JustWatch page for the title. null only when none exists.
 */
export function resolveProviderLink(p: WatchProvider, title: string, links: WatchLinkMap | null | undefined, tmdbLink: string | null | undefined): ProviderLink | null {
  const direct = links?.byProvider[String(p.provider_id)] ?? links?.byName[normProviderName(p.provider_name)];
  if (direct) return { url: direct, kind: 'direct' };
  const search = providerSearchUrl(p.provider_name, title);
  if (search) return { url: search, kind: 'search' };
  return tmdbLink ? { url: tmdbLink, kind: 'tmdb' } : null;
}
