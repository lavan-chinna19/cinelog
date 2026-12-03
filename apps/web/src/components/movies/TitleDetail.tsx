'use client';
import Image from 'next/image';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ArrowLeft, BookmarkPlus, Check, CheckCircle2, Clock, ExternalLink, Eye, Film, Layers, PenLine, Play, Star, Tv } from 'lucide-react';
import {
  backdropUrl, formatDate, lastWatchedOn, formatRating, formatTmdbScore, posterUrl, releaseYear, rentOrBuy, resolveProviderLink, resolveWikipediaUrl, seasonsLabel, seriesStatusLabel,
  type BlogPost, type MediaType, type MovieDetails, type ProviderLink, type WatchLinkMap, type WatchProvider, type WatchProviders,
} from '@cinelog/shared';
import { getApi } from '@/lib/api';
import { useAsync } from '@/lib/useAsync';
import { useSession } from '@/components/SessionProvider';
import { BlogEditorModal, BlogPostCard } from '@/components/blog/BlogPosts';
import { Avatar, Badge, Button, EmptyState, ErrorState, Poster, Skeleton, StarRating, useToast } from '@/components/ui';
import { WatchedFormModal } from './WatchedForm';
import { EpisodeTracker } from './EpisodeTracker';

function ProviderLogo({ p, sub, link }: { p: WatchProvider; sub?: string; link?: ProviderLink | null }) {
  const src = posterUrl(p.logo_path, 'w92');
  const hint = link ? (link.kind === 'direct' ? `Open ${p.provider_name}` : link.kind === 'search' ? `Search ${p.provider_name}` : 'See offers') : p.provider_name;
  const inner = <>
    {src ? <Image src={src} alt={p.provider_name} width={48} height={48} className="h-12 w-12 rounded-xl ring-1 ring-line transition group-hover:ring-amber" />
      : <div className="grid h-12 w-12 place-items-center rounded-xl bg-surface-raised text-xs ring-1 ring-line">{p.provider_name.slice(0, 2)}</div>}
    <span className="line-clamp-2 text-[10px] leading-tight text-ink-muted group-hover:text-ink">{p.provider_name}</span>
    {sub && <span className="text-[10px] text-lavender">{sub}</span>}
  </>;
  const cls = 'group flex w-16 flex-col items-center gap-1 text-center';
  return link
    ? <a href={link.url} target="_blank" rel="noopener noreferrer" className={cls} title={hint} data-link-kind={link.kind}>{inner}</a>
    : <div className={cls} title={p.provider_name}>{inner}</div>;
}

/**
 * "Where to watch" for India. Each logo opens the title itself on that platform when a direct link is
 * known (looked up server-side), else the platform's search for the title, else the TMDB offers page.
 * Renders nothing when TMDB has no IN data.
 */
export function WhereToWatch({ providers, d }: { providers: WatchProviders | null; d: Pick<MovieDetails, 'tmdb_id' | 'media_type' | 'title' | 'release_date'> }) {
  const [links, setLinks] = useState<WatchLinkMap | null>(null);
  useEffect(() => {
    if (!providers) return;
    let alive = true;
    getApi().titles.watchLinks(d).then((l) => { if (alive) setLinks(l); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d.tmdb_id, d.media_type, !!providers]);
  if (!providers) return null;
  const rb = rentOrBuy(providers);
  const link = (p: WatchProvider) => resolveProviderLink(p, d.title, links, providers.link);
  return (
    <section className="space-y-4 rounded-3xl border border-line bg-surface/60 p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-heading text-lg font-semibold">Where to watch <span className="text-sm font-normal text-ink-muted">· India</span></h2>
        {providers.link && <a href={providers.link} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-lavender hover:underline">All offers <ExternalLink className="h-3 w-3" /></a>}
      </div>
      {providers.stream.length > 0 && <div><p className="mb-2 text-xs font-medium uppercase tracking-wide text-ink-muted">Stream</p><div className="flex flex-wrap gap-3">{providers.stream.map((p) => <ProviderLogo key={p.provider_id} p={p} link={link(p)} />)}</div></div>}
      {providers.free.length > 0 && <div><p className="mb-2 text-xs font-medium uppercase tracking-wide text-ink-muted">Free</p><div className="flex flex-wrap gap-3">{providers.free.map((p) => <ProviderLogo key={p.provider_id} p={p} link={link(p)} />)}</div></div>}
      {rb.length > 0 && <div><p className="mb-2 text-xs font-medium uppercase tracking-wide text-ink-muted">Rent or buy</p><div className="flex flex-wrap gap-3">{rb.map((p) => <ProviderLogo key={p.provider_id} p={p} sub={p.kinds.join(' · ')} link={link(p)} />)}</div></div>}
      <p className="text-[11px] text-ink-muted">Tap a logo to open it there. Availability from <a href="https://www.themoviedb.org" target="_blank" rel="noopener noreferrer" className="underline">TMDB</a>, powered by <a href="https://www.justwatch.com" target="_blank" rel="noopener noreferrer" className="underline">JustWatch</a>.</p>
    </section>
  );
}

function WikipediaButton({ d }: { d: MovieDetails }) {
  const [busy, setBusy] = useState(false);
  async function open() {
    // open synchronously (popup blockers), then point it at the resolved article
    const win = window.open('about:blank', '_blank');
    if (win) win.opener = null;
    setBusy(true);
    try {
      const { url } = await resolveWikipediaUrl({ wikidataId: d.wikidata_id, title: d.title, year: releaseYear(d.release_date), mediaType: d.media_type });
      if (win) win.location.href = url; else window.open(url, '_blank', 'noopener,noreferrer');
    } finally { setBusy(false); }
  }
  return <Button variant="secondary" onClick={open} loading={busy}><ExternalLink className="h-4 w-4" /> Wikipedia</Button>;
}

function BlogSection({ d }: { d: MovieDetails }) {
  const api = getApi();
  const toast = useToast();
  const { profile } = useSession();
  const posts = useAsync(() => api.blogs.forTitle(d.tmdb_id, d.media_type ?? 'movie'), [d.tmdb_id]);
  const [writing, setWriting] = useState(false);
  const [editing, setEditing] = useState<BlogPost | null>(null);
  const isGuest = !!profile?.is_guest;

  async function remove(p: BlogPost) {
    if (!confirm('Delete this post?')) return;
    try { await api.blogs.remove(p.id); posts.setData((xs) => xs?.filter((x) => x.id !== p.id) ?? null); toast('Post deleted'); }
    catch (e) { toast((e as Error).message, 'error'); }
  }

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-heading text-lg font-semibold">Posts</h2>
        {isGuest
          ? <Link href="/claim" className="text-sm text-lavender hover:underline">Create a free account to write posts</Link>
          : <Button size="sm" onClick={() => { setEditing(null); setWriting(true); }}><PenLine className="h-4 w-4" /> Write a post</Button>}
      </div>
      {posts.error && <ErrorState message={posts.error} onRetry={() => posts.reload()} />}
      {posts.loading ? <Skeleton className="h-28" /> : !posts.data?.length
        ? <p className="rounded-2xl border border-dashed border-line p-6 text-center text-sm text-ink-muted">No posts you can see yet.{!isGuest && ' Be the first to write one.'}</p>
        : <div className="space-y-3">{posts.data.map((p) => (
            <BlogPostCard key={`${p.id}:${p.updated_at}`} post={p} mine={p.author_id === profile?.id}
              onEdit={() => { setEditing(p); setWriting(true); }} onDelete={() => remove(p)} />
          ))}</div>}
      <BlogEditorModal open={writing} onClose={() => setWriting(false)} movie={d} editing={editing}
        onSaved={(saved) => posts.setData((xs) => editing ? (xs ?? []).map((x) => (x.id === saved.id ? saved : x)) : [saved, ...(xs ?? [])])} />
    </section>
  );
}

export function TitleDetail({ tmdbId, mediaType = 'movie' }: { tmdbId: number; mediaType?: MediaType }) {
  const api = getApi();
  const toast = useToast();
  const details = useAsync(() => api.titles.details(tmdbId, mediaType), [tmdbId, mediaType]);
  const mine = useAsync(() => api.titles.myStatus(tmdbId, mediaType), [tmdbId, mediaType]);
  const isTv = mediaType === 'tv';
  const noun = isTv ? 'Series' : 'Movie';
  const [logging, setLogging] = useState(false);
  const [adding, setAdding] = useState(false);
  useEffect(() => { if (details.data) document.title = `${details.data.title} · CineLog`; }, [details.data]);

  if (details.loading) return <div className="space-y-6"><Skeleton className="h-64" /><Skeleton className="h-40" /></div>;
  if (details.error || !details.data) return <ErrorState message={details.error ?? `${noun} not found`} onRetry={() => details.reload()} />;
  const d = details.data;
  const backdrop = backdropUrl(d.backdrop_path, 'w1280');
  const score = formatTmdbScore(d.vote_average);
  const lastRated = mine.data?.diary.find((x) => x.rating !== null);
  const lastWatched = lastWatchedOn(mine.data?.diary ?? []);
  const status = seriesStatusLabel(d.status);
  const counts = seasonsLabel(d.number_of_seasons, d.number_of_episodes);

  async function startWatching() {
    setAdding(true);
    try {
      if (mine.data?.watchlist) await api.watchlist.setStatus(mine.data.watchlist.id, 'currently_watching');
      else await api.watchlist.add(d, 'currently_watching');
      toast(`Watching ${d.title} — it's in Continue Watching`); mine.reload(true);
    } catch (e) { toast((e as Error).message, 'error'); } finally { setAdding(false); }
  }
  async function finishWatching() {
    if (!mine.data?.watchlist) return;
    setAdding(true);
    try { await api.watchlist.markWatched(mine.data.watchlist.id); toast(`${d.title} added to your diary (today)`); mine.reload(true); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setAdding(false); }
  }
  async function addToWatchlist() {
    setAdding(true);
    try {
      const r = await api.watchlist.add(d);
      toast(r.status === 'exists' ? 'Already in your watchlist' : `Added ${d.title} to your watchlist`, r.status === 'exists' ? 'info' : 'success');
      mine.reload(true);
    } catch (e) { toast((e as Error).message, 'error'); } finally { setAdding(false); }
  }

  return (
    <div className="space-y-8">
      <button onClick={() => history.back()} className="inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-ink"><ArrowLeft className="h-4 w-4" /> Back</button>
      <section className="relative overflow-hidden rounded-3xl border border-line bg-surface/60">
        {backdrop && <Image src={backdrop} alt="" fill priority className="object-cover opacity-25" sizes="100vw" />}
        <div className="absolute inset-0 bg-gradient-to-t from-bg via-bg/80 to-bg/30" />
        <div className="relative flex flex-col gap-6 p-5 sm:flex-row sm:p-8">
          <Poster path={d.poster_path} title={d.title} size="w500" priority className="w-40 shrink-0 self-center shadow-card sm:w-52 sm:self-start" />
          <div className="min-w-0 flex-1 space-y-3">
            <h1 className="font-heading text-3xl font-bold tracking-tight sm:text-4xl">{d.title} <span className="font-normal text-ink-muted">{releaseYear(d.release_date)}{isTv && d.release_date ? `–${status === 'Ended' || status === 'Cancelled' ? releaseYear(d.last_air_date ?? null) : ''}` : ''}</span></h1>
            {isTv && (
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="amber"><Tv className="h-3 w-3" /> Series</Badge>
                {status && <Badge tone={status === 'Returning' || status === 'In production' ? 'success' : 'muted'}>{status}</Badge>}
                {counts && <span className="inline-flex items-center gap-1 text-sm text-ink-muted"><Layers className="h-4 w-4" />{counts}</span>}
              </div>
            )}
            {d.tagline && <p className="font-accent text-lg italic text-lavender">{d.tagline}</p>}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-ink-muted">
              {score && <span className="inline-flex items-center gap-1 text-amber"><Star className="h-4 w-4 fill-amber" />{score}<span className="text-ink-muted">/10 TMDB</span></span>}
              {d.runtime ? <span className="inline-flex items-center gap-1"><Clock className="h-4 w-4" />{isTv ? `~${d.runtime}m per episode` : `${Math.floor(d.runtime / 60)}h ${d.runtime % 60}m`}</span> : null}
              {d.release_date && <span>{isTv ? 'First aired ' : ''}{formatDate(d.release_date)}</span>}
              {d.directors.length > 0 && <span>Directed by <span className="text-ink">{d.directors.join(', ')}</span></span>}
              {isTv && !!d.creators?.length && <span>Created by <span className="text-ink">{d.creators.join(', ')}</span></span>}
              {isTv && !!d.networks?.length && <span>{d.networks.slice(0, 2).join(', ')}</span>}
            </div>
            <div className="flex flex-wrap gap-1.5">{d.genres.map((g) => <Badge key={g} tone="lavender">{g}</Badge>)}</div>
            <p className="max-w-3xl text-sm leading-relaxed">{d.overview ?? 'No overview available.'}</p>
            {mine.data && (mine.data.watchlist || mine.data.diary.length > 0) && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {mine.data.watchlist && <Badge tone="amber"><Check className="h-3 w-3" /> {mine.data.watchlist.status === 'currently_watching' ? 'Watching' : 'In your watchlist'}</Badge>}
                {mine.data.diary.length > 0 && <Badge tone="success"><Eye className="h-3 w-3" /> Watched {mine.data.diary.length}×{lastWatched ? <> · last {formatDate(lastWatched)}</> : null}</Badge>}
                {lastRated && <span className="inline-flex items-center gap-1 text-ink-muted">Your rating <StarRating value={lastRated.rating} size={13} /> {formatRating(lastRated.rating)}</span>}
              </div>
            )}
            <div className="flex flex-wrap gap-2 pt-1">
              {!mine.data?.watchlist && <Button onClick={addToWatchlist} loading={adding}><BookmarkPlus className="h-4 w-4" /> Watchlist</Button>}
              {!isTv && mine.data && mine.data.watchlist?.status !== 'currently_watching' && <Button variant="secondary" onClick={startWatching} loading={adding}><Play className="h-4 w-4" /> Start watching</Button>}
              {!isTv && mine.data?.watchlist?.status === 'currently_watching' && <Button variant="secondary" onClick={finishWatching} loading={adding} title="Moves it to your diary dated today"><CheckCircle2 className="h-4 w-4" /> Mark watched</Button>}
              <Button variant="lavender" onClick={() => setLogging(true)}><Eye className="h-4 w-4" /> {mine.data?.diary.length ? 'Log rewatch' : 'Log as watched'}</Button>
              <WikipediaButton d={d} />
            </div>
          </div>
        </div>
      </section>

      <WhereToWatch providers={d.providers} d={d} />

      {isTv && <EpisodeTracker d={d} onChanged={() => mine.reload(true)} />}

      {d.cast.length > 0 && (
        <section className="space-y-3">
          <h2 className="font-heading text-lg font-semibold">Cast</h2>
          <div className="no-scrollbar flex gap-4 overflow-x-auto pb-2">
            {d.cast.map((c) => (
              <div key={c.id} className="w-24 shrink-0 text-center">
                <div className="mx-auto"><Avatar url={posterUrl(c.profile_path, 'w185')} name={c.name} size={72} /></div>
                <p className="mt-2 line-clamp-2 text-xs font-medium">{c.name}</p>
                {c.character && <p className="line-clamp-2 text-[11px] text-ink-muted">{c.character}</p>}
              </div>
            ))}
          </div>
        </section>
      )}

      <BlogSection d={d} />

      <p className="flex items-center gap-1.5 text-[11px] text-ink-muted"><Film className="h-3 w-3" /> {noun} data from TMDB. This product uses the TMDB API but is not endorsed or certified by TMDB.</p>

      <WatchedFormModal open={logging} onClose={() => setLogging(false)} title={`Log “${d.title}”`} submitLabel="Add to diary"
        onSubmit={async (v) => {
          if (mine.data?.watchlist) await api.watchlist.markWatched(mine.data.watchlist.id, { watched_on: v.watched_on, rating: v.rating, note: v.note });
          else await api.diary.log(d, { watched_on: v.watched_on, rating: v.rating, note: v.note });
          toast(`${d.title} added to your diary`); mine.reload(true);
        }} />
    </div>
  );
}

export function TitleNotFound({ mediaType = 'movie' }: { mediaType?: MediaType }) {
  const noun = mediaType === 'tv' ? 'series' : 'movie';
  return <EmptyState title={`${noun[0].toUpperCase()}${noun.slice(1)} not found`} body={`That link doesn't point to a ${noun}.`} />;
}
