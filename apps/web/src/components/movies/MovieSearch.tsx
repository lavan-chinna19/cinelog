'use client';
import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { Search, Star, Tv } from 'lucide-react';
import { formatTmdbScore, releaseYear, seasonsLabel, titleKey, type SearchKind, type TmdbMovie } from '@cinelog/shared';
import { getApi } from '@/lib/api';
import { useDebounced } from '@/lib/useAsync';
import { Badge, Button, EmptyState, ErrorState, Input, Poster, Skeleton, Tabs } from '../ui';

const KIND_TABS: { id: SearchKind; label: string }[] = [{ id: 'all', label: 'All' }, { id: 'movie', label: 'Movies' }, { id: 'tv', label: 'Series' }];
const PLACEHOLDER: Record<SearchKind, string> = { all: 'Search movies and series…', movie: 'Search movies by title…', tv: 'Search series, sitcoms, web series…' };

/** TMDB search (movies, series or both) with debounced input, pagination, loading/error/empty states. */
export function MovieSearch({ renderAction, onSelect, selectedKey, autoFocus = true, hrefFor, hint = true, overviewLines = 2, initialKind = 'all', showKinds = true }: {
  renderAction?: (m: TmdbMovie) => ReactNode; onSelect?: (m: TmdbMovie) => void;
  /** titleKey() of the highlighted result. */
  selectedKey?: string; autoFocus?: boolean;
  /** Turns each result into a link (e.g. to the movie / series page). */
  hrefFor?: (m: TmdbMovie) => string; hint?: boolean; overviewLines?: 2 | 3;
  initialKind?: SearchKind; showKinds?: boolean;
}) {
  const api = getApi();
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<SearchKind>(initialKind);
  const query = useDebounced(q, 400);
  const [items, setItems] = useState<TmdbMovie[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!query.trim()) { setItems([]); setHasMore(false); return; }
    setLoading(true); setError(null);
    api.tmdb!.search(query, 1, kind)
      .then((r) => { if (!cancelled) { setItems(r.items); setPage(1); setHasMore(r.hasMore); } })
      .catch((e) => !cancelled && setError(e.message))
      .finally(() => !cancelled && setLoading(false));
    return () => { cancelled = true; };
  }, [query, kind, api]);

  async function more() {
    setLoading(true);
    try { const r = await api.tmdb!.search(query, page + 1, kind); setItems((x) => [...x, ...r.items]); setPage(page + 1); setHasMore(r.hasMore); }
    catch (e) { setError((e as Error).message); } finally { setLoading(false); }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="flex-1"><Input autoFocus={autoFocus} value={q} onChange={(e) => setQ(e.target.value)} placeholder={PLACEHOLDER[kind]} icon={<Search className="h-4 w-4" />} aria-label="Search movies and series" /></div>
        {showKinds && <Tabs<SearchKind> value={kind} onChange={setKind} tabs={KIND_TABS} />}
      </div>
      {error && <ErrorState message={error} />}
      {!q.trim() && hint && <p className="py-6 text-center text-sm text-ink-muted">Start typing to search millions of movies and series from TMDB.</p>}
      {q.trim() && !loading && !error && query === q && items.length === 0 && <EmptyState icon={<Search className="h-7 w-7" />} title="No matches" body={`Nothing found for “${q}”. Try another title.`} />}
      <ul className="space-y-2">
        {items.map((m) => {
          const score = formatTmdbScore(m.vote_average);
          const key = titleKey(m.media_type, m.tmdb_id);
          const isTv = m.media_type === 'tv';
          const seasons = isTv ? seasonsLabel(m.number_of_seasons) : '';
          const body = (
            <>
              <Poster path={m.poster_path} title={m.title} size="w154" className="w-16 shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="font-medium leading-tight">
                  {m.title} <span className="font-normal text-ink-muted">({releaseYear(m.release_date)}{isTv && m.release_date ? '–' : ''})</span>
                  {isTv && <Badge tone="amber" className="ml-2 align-middle"><Tv className="h-3 w-3" /> Series</Badge>}
                </p>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs">
                  {score && <span className="inline-flex items-center gap-0.5 text-amber" title="TMDB rating"><Star className="h-3 w-3 fill-amber" />{score}</span>}
                  {seasons && <span className="text-ink-muted">{seasons}</span>}
                  <span className="text-lavender">{m.genres.slice(0, 3).join(' · ')}</span>
                </p>
                <p className={`mt-1 text-xs text-ink-muted ${overviewLines === 3 ? 'line-clamp-3' : 'line-clamp-2'}`}>{m.overview ?? 'No overview available.'}</p>
                {renderAction && <div className="mt-2 flex flex-wrap gap-2" onClick={(e) => { e.stopPropagation(); e.preventDefault(); }}>{renderAction(m)}</div>}
              </div>
            </>
          );
          const cls = `flex gap-3 rounded-2xl border p-2.5 transition ${onSelect || hrefFor ? 'cursor-pointer hover:border-amber/50' : ''} ${selectedKey === key ? 'border-amber bg-amber/5' : 'border-line bg-bg/40'}`;
          return (
            <li key={key}>
              {hrefFor ? <Link href={hrefFor(m)} className={cls}>{body}</Link> : <div onClick={() => onSelect?.(m)} className={cls}>{body}</div>}
            </li>
          );
        })}
        {loading && Array.from({ length: 3 }).map((_, i) => (
          <li key={`s${i}`} className="flex gap-3 rounded-2xl border border-line p-2.5"><Skeleton className="h-24 w-16" /><div className="flex-1 space-y-2"><Skeleton className="h-4 w-1/2" /><Skeleton className="h-3 w-full" /><Skeleton className="h-3 w-2/3" /></div></li>
        ))}
      </ul>
      {hasMore && !loading && <Button variant="secondary" className="w-full" onClick={more}>Load more</Button>}
    </div>
  );
}
