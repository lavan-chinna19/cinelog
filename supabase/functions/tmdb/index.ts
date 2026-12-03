// TMDB proxy — keeps the TMDB credential server-side. Both apps call this with
// the signed-in user's JWT:  supabase.functions.invoke('tmdb', { body: {...} })
//
//   { action: 'search',  query: string, page?: number }
//   { action: 'details', id: number }
//   { action: 'trending' }
//   { action: 'genres' }
//   { action: 'get', path: '/movie/123/watch/providers', params?: {...} }  (whitelisted paths only)
import { corsHeaders, json } from '../_shared/cors.ts';

const BASE = 'https://api.themoviedb.org/3';
const READ_TOKEN = Deno.env.get('API_Read_Access_Token') ?? Deno.env.get('TMDB_READ_TOKEN');
const API_KEY = Deno.env.get('API_Key') ?? Deno.env.get('TMDB_API_KEY');

async function tmdb(path: string, params: Record<string, string | number> = {}) {
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  url.searchParams.set('language', 'en-US');
  const headers: Record<string, string> = { accept: 'application/json' };
  if (READ_TOKEN) headers.Authorization = `Bearer ${READ_TOKEN}`;
  else if (API_KEY) url.searchParams.set('api_key', API_KEY);
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`TMDB ${res.status}`);
  return res.json();
}

// Generic GETs the apps may make. Anything else is rejected.
const ALLOWED_PATHS: RegExp[] = [
  /^\/(movie|tv)\/\d{1,9}$/,
  /^\/(movie|tv)\/\d{1,9}\/(credits|external_ids|watch\/providers|recommendations|similar|videos)$/,
  /^\/tv\/\d{1,9}\/(aggregate_credits|content_ratings)$/,
  /^\/tv\/\d{1,9}\/season\/\d{1,3}$/,
  /^\/trending\/(movie|tv|all)\/(day|week)$/,
  /^\/search\/(movie|tv|multi)$/,
  /^\/genre\/(movie|tv)\/list$/,
];
const APPEND_OK = new Set(['credits', 'aggregate_credits', 'external_ids', 'watch/providers', 'recommendations', 'similar', 'videos', 'content_ratings']);

/** Only whitelisted query params, clamped. */
function safeParams(path: string, raw: unknown): Record<string, string | number> | null {
  const p = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: Record<string, string | number> = {};
  if (p.page !== undefined) out.page = Math.min(Math.max(Number(p.page) || 1, 1), 500);
  if (path.startsWith('/search/')) {
    const q = String(p.query ?? '').trim().slice(0, 100);
    if (!q) return null;
    out.query = q; out.include_adult = 'false';
  }
  if (p.append_to_response !== undefined) {
    const parts = String(p.append_to_response).split(',').map((x) => x.trim()).filter(Boolean);
    if (!parts.length || parts.length > 5 || parts.some((x) => !APPEND_OK.has(x))) return null;
    out.append_to_response = parts.join(',');
  }
  if (p.region !== undefined) {
    const r = String(p.region).toUpperCase();
    if (!/^[A-Z]{2}$/.test(r)) return null;
    out.region = r;
  }
  return out;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  if (!READ_TOKEN && !API_KEY) {
    return json({ error: 'TMDB is not configured. Run: supabase secrets set API_Read_Access_Token=...' }, 503);
  }
  try {
    const body = await req.json().catch(() => ({}));
    switch (body.action) {
      case 'search': {
        const query = String(body.query ?? '').trim().slice(0, 100);
        if (!query) return json({ results: [], page: 1, total_pages: 0 });
        const page = Math.min(Math.max(Number(body.page) || 1, 1), 500);
        return json(await tmdb('/search/movie', { query, page, include_adult: 'false' }));
      }
      case 'details': {
        const id = Number(body.id);
        if (!Number.isInteger(id) || id <= 0) return json({ error: 'Invalid id' }, 400);
        return json(await tmdb(`/movie/${id}`));
      }
      case 'trending':
        return json(await tmdb('/trending/movie/week'));
      case 'genres':
        return json(await tmdb('/genre/movie/list'));
      case 'get': {
        const path = String(body.path ?? '');
        if (!ALLOWED_PATHS.some((re) => re.test(path))) return json({ error: 'Path not allowed' }, 400);
        const params = safeParams(path, body.params);
        if (!params) return json(path.startsWith('/search/') ? { results: [], page: 1, total_pages: 0 } : { error: 'Invalid parameters' }, path.startsWith('/search/') ? 200 : 400);
        return json(await tmdb(path, params));
      }
      default:
        return json({ error: 'Unknown action' }, 400);
    }
  } catch (e) {
    return json({ error: (e as Error).message }, 502);
  }
});
