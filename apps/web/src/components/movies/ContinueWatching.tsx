'use client';
import Link from 'next/link';
import { useState } from 'react';
import { CheckCircle2, Play, Tv } from 'lucide-react';
import { episodeLabel, releaseYear, timeAgo, type ContinueItem } from '@cinelog/shared';
import { getApi } from '@/lib/api';
import { Badge, Button, Poster, useToast } from '@/components/ui';
import { movieHref } from './MovieCard';
import { ProgressBar } from './EpisodeTracker';

/** One "Continue Watching" card: series → next episode + progress; movie → Mark watched (diary, today). */
export function ContinueCard({ item, onDone }: { item: ContinueItem; onDone?: () => void }) {
  const api = getApi();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const href = movieHref(item.movie.tmdb_id, item.movie.media_type);
  async function finishMovie() {
    if (!item.watchlist_id) return;
    setBusy(true);
    try { await api.watchlist.markWatched(item.watchlist_id); toast(`${item.movie.title} added to your diary (today)`); onDone?.(); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  }
  return (
    <article className="flex gap-3 rounded-2xl border border-line bg-surface/60 p-2.5 animate-fade-up">
      <Link href={href} className="w-20 shrink-0"><Poster path={item.movie.poster_path} title={item.movie.title} size="w185" /></Link>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 py-0.5">
        <Link href={href} className="line-clamp-1 font-medium hover:text-amber" title={item.movie.title}>{item.movie.title}</Link>
        <p className="flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
          {item.kind === 'tv' ? <Badge tone="amber"><Tv className="h-3 w-3" /> Series</Badge> : <Badge>Movie</Badge>}
          <span>{releaseYear(item.movie.release_date)}</span><span>· {timeAgo(item.activity)}</span>
        </p>
        {item.kind === 'tv' ? (
          <>
            <p className="text-sm">{item.next ? <>Next: <span className="font-semibold text-amber">{episodeLabel(item.next.season, item.next.episode)}</span></>
              : item.caughtUp ? <span className="text-success">Caught up · waiting for new episodes</span> : <span className="text-ink-muted">Open the series to track episodes</span>}</p>
            {item.aired ? <div className="mt-auto space-y-1"><ProgressBar value={item.watched ?? 0} max={item.aired} /><p className="text-[11px] text-ink-muted">{item.watched ?? 0} of {item.aired} episodes</p></div> : null}
            <Link href={href} className="mt-1 self-start"><Button size="sm" variant="secondary"><Play className="h-3.5 w-3.5" /> {item.next ? 'Track episodes' : 'Open series'}</Button></Link>
          </>
        ) : (
          <div className="mt-auto flex flex-wrap gap-2">
            <Button size="sm" variant="lavender" loading={busy} onClick={finishMovie} title="Moves it to your diary dated today"><CheckCircle2 className="h-3.5 w-3.5" /> Mark watched</Button>
          </div>
        )}
      </div>
    </article>
  );
}

export function ContinueGrid({ items, onDone }: { items: ContinueItem[]; onDone?: () => void }) {
  return <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{items.map((i) => <ContinueCard key={`${i.kind}:${i.movie.tmdb_id}`} item={i} onDone={onDone} />)}</div>;
}
