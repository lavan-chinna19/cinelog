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
