// TMDB proxy on Vercel. Keeps the TMDB credential server-side and reads it from
// the Vercel environment variables:
//   API_Read_Access_Token  (TMDB v4 "API Read Access Token", sent as Bearer)  – preferred
//   API_Key                (TMDB v3 "API Key", sent as ?api_key=)              – fallback
// Only signed-in CineLog users may call it (cookie session on web, Bearer JWT from mobile).
import { NextResponse, type NextRequest } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getServerSupabase } from '@/lib/supabase/server';
import { lookupWatchLinks } from '@/lib/justwatch';

export const dynamic = 'force-dynamic';

const BASE = 'https://api.themoviedb.org/3';

function creds() {
  return {
    readToken: process.env.API_Read_Access_Token?.trim() || process.env.TMDB_READ_TOKEN?.trim(),
    apiKey: process.env.API_Key?.trim() || process.env.TMDB_API_KEY?.trim(),
  };
}

async function tmdb(path: string, params: Record<string, string | number> = {}) {
  const { readToken, apiKey } = creds();
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  url.searchParams.set('language', 'en-US');
  const headers: Record<string, string> = { accept: 'application/json' };
  if (readToken) headers.Authorization = `Bearer ${readToken}`;
  else if (apiKey) url.searchParams.set('api_key', apiKey);
  let res = await fetch(url, { headers, next: { revalidate: path.startsWith('/search') ? 0 : 3600 } });
  // If the read token is rejected but a v3 key exists, retry with the key.
  if (res.status === 401 && readToken && apiKey) {
    url.searchParams.set('api_key', apiKey);
    res = await fetch(url, { headers: { accept: 'application/json' } });
  }
  if (!res.ok) throw new Error(res.status === 401 ? 'TMDB rejected the API credentials.' : `TMDB error ${res.status}`);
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

async function signedIn(req: NextRequest) {
  const bearer = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  if (bearer) {
    const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
    const { data } = await sb.auth.getUser(bearer);
    if (data.user) return true;
  }
  const { data } = await (await getServerSupabase()).auth.getUser();
  return Boolean(data.user);
}

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: cors });

export function OPTIONS() { return new NextResponse(null, { status: 204, headers: cors }); }

export async function POST(req: NextRequest) {
  const { readToken, apiKey } = creds();
  if (!readToken && !apiKey) return json({ error: 'TMDB is not configured. Set API_Read_Access_Token (or API_Key) in Vercel.' }, 503);
  if (!(await signedIn(req))) return json({ error: 'Please log in.' }, 401);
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
      case 'trending': return json(await tmdb('/trending/movie/week'));
      case 'genres': return json(await tmdb('/genre/movie/list'));
      case 'watch_links': {
        // Direct per-platform links for one title (JustWatch offers), cached server-side; never errors.
        const id = Number(body.id);
        const mediaType = body.media_type === 'tv' ? 'tv' : 'movie';
        const title = String(body.title ?? '').trim().slice(0, 200);
        if (!Number.isInteger(id) || id <= 0 || !title) return json({ error: 'Invalid title' }, 400);
        const region = /^[A-Za-z]{2}$/.test(String(body.region ?? '')) ? String(body.region).toUpperCase() : 'IN';
        const year = /^\d{4}$/.test(String(body.year ?? '')) ? String(body.year) : null;
        return json(await lookupWatchLinks({ tmdbId: id, mediaType, title, year, country: region }));
      }
      case 'get': {
        const path = String(body.path ?? '');
        if (!ALLOWED_PATHS.some((re) => re.test(path))) return json({ error: 'Path not allowed' }, 400);
        const params = safeParams(path, body.params);
        if (!params) return json(path.startsWith('/search/') ? { results: [], page: 1, total_pages: 0 } : { error: 'Invalid parameters' }, path.startsWith('/search/') ? 200 : 400);
        return json(await tmdb(path, params));
      }
      default: return json({ error: 'Unknown action' }, 400);
    }
  } catch (e) {
    return json({ error: (e as Error).message }, 502);
  }
}
