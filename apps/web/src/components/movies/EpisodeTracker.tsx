'use client';
import clsx from 'clsx';
import { useEffect, useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Loader2 } from 'lucide-react';
import {
  airingFromDetails, airedInSeason, episodeLabel, epKey, formatDate, isEpisodeAired, nextEpisode, releaseYear, seasonProgress, showProgress, todayISO,
  type MovieDetails, type SeasonEpisode, type SeasonSummary, type SetEpisodesResult,
} from '@cinelog/shared';
import { getApi } from '@/lib/api';
import { useAsync } from '@/lib/useAsync';
import { Badge, Button, Poster, Skeleton, useToast } from '@/components/ui';

export function ProgressBar({ value, max, className }: { value: number; max: number; className?: string }) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return (
    <div className={clsx('h-1.5 w-full overflow-hidden rounded-full bg-surface-raised', className)} role="progressbar" aria-valuemin={0} aria-valuemax={max} aria-valuenow={value}>
      <div className="h-full rounded-full bg-gradient-to-r from-amber to-lavender transition-all" style={{ width: `${pct}%` }} />
    </div>
  );
}

type SeasonEp = SeasonEpisode & { name: string | null; runtime: number | null };

/**
 * Seasons → episodes with checkboxes, per-season + overall progress, "Mark season watched".
 * Only aired episodes count; specials (season 0) can be ticked but never count.
 */
export function EpisodeTracker({ d, onChanged }: { d: MovieDetails; onChanged?: (r: SetEpisodesResult) => void }) {
  const api = getApi();
  const toast = useToast();
  const today = todayISO();
  const airing = useMemo(() => airingFromDetails(d), [d]);
  const watched = useAsync(() => api.episodes.watched(d.tmdb_id), [d.tmdb_id]);
  const [open, setOpen] = useState<number | null>(null);
  const [eps, setEps] = useState<Record<number, SeasonEp[]>>({});
  const [loadingSeason, setLoadingSeason] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const w = watched.data ?? new Set<string>();
  const overall = showProgress(airing, w);
  const next = nextEpisode(airing, w);
  const seasons: SeasonSummary[] = d.seasons ?? [];

  // Keep the stored state honest when TMDB moved on (new episodes aired, or the show ended).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const p = await api.episodes.progress(d.tmdb_id);
        if (!p || cancelled) return;
        const total = overall.aired;
        if (p.aired_total !== total || (p.show_status ?? null) !== (airing.status ?? null)) {
          const r = await api.episodes.sync(p.movie_id, airing);
          if (!cancelled && r.logged) { toast(`Finished ${d.title} — logged to your diary`); onChanged?.(r); }
        }
      } catch { /* best effort */ }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d.tmdb_id]);

  async function loadSeason(n: number) {
    if (eps[n]) return eps[n];
    setLoadingSeason(n);
    try {
      const s = await api.tmdb!.season(d.tmdb_id, n);
      const list: SeasonEp[] = (s.episodes ?? []).map((e: any) => ({ season_number: n, episode_number: e.episode_number, air_date: e.air_date || null, name: e.name || null, runtime: e.runtime ?? null }));
      setEps((x) => ({ ...x, [n]: list }));
      return list;
    } catch (e) { toast((e as Error).message, 'error'); return null; } finally { setLoadingSeason(null); }
  }
  async function toggleSeason(n: number) {
    if (open === n) return setOpen(null);
    setOpen(n);
    await loadSeason(n);
  }

  async function apply(list: { season: number; episode: number }[], mark: boolean, key: string) {
    if (!list.length) return;
    setBusy(key);
    const prev = watched.data;
    const next = new Set(prev ?? []);
    for (const e of list) (mark ? next.add(epKey(e.season, e.episode)) : next.delete(epKey(e.season, e.episode)));
    watched.setData(next); // optimistic
    try {
      const r = await api.episodes.set(d, list, mark, airing, todayISO());
      if (r.logged) toast(`All caught up on ${d.title} — logged to your diary`);
      else if (r.state === 'caught_up' && mark) toast(`Caught up on ${d.title}. It stays in your watchlist until new episodes air.`, 'info');
      onChanged?.(r);
    } catch (e) { watched.setData(prev ?? null); toast((e as Error).message, 'error'); } finally { setBusy(null); }
  }

  if (!seasons.length) return null;
  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 className="font-heading text-lg font-semibold">Episodes <span className="text-sm font-normal text-ink-muted">· {seasons.filter((x) => x.season_number > 0).length} seasons</span></h2>
        {watched.data && overall.aired > 0 && (
          <span className="text-sm text-ink-muted">
            {overall.caughtUp ? <Badge tone="success"><Check className="h-3 w-3" /> {d.status === 'Ended' || d.status === 'Canceled' ? 'Finished' : 'Caught up'}</Badge>
              : next ? <>Next: <span className="font-medium text-amber">{episodeLabel(next.season, next.episode)}</span></> : null}
          </span>
        )}
      </div>
      <div className="space-y-2 rounded-3xl border border-line bg-surface/60 p-4">
        {watched.loading ? <Skeleton className="h-4" /> : (
          <>
            <div className="flex items-baseline justify-between text-sm"><span>Overall</span><span className="text-ink-muted">{overall.watched} of {overall.aired} aired episodes · {overall.percent}%</span></div>
            <ProgressBar value={overall.watched} max={overall.aired} />
          </>
        )}
      </div>
      <ul className="space-y-2">
        {seasons.map((s) => {
          const list = eps[s.season_number];
          const sp = list ? seasonProgress(list, w, airing.lastAired, today) : null;
          const airedEst = airedInSeason(s, airing.lastAired);
          const watchedEst = [...w].filter((k) => k.startsWith(`${s.season_number}:`) && Number(k.split(':')[1]) <= (s.season_number > 0 ? airedEst : 1e9)).length;
          const aired = sp ? sp.aired : (s.season_number > 0 ? airedEst : null);
          const done = sp ? sp.watched : watchedEst;
          const isOpen = open === s.season_number;
          const airedEps = (list ?? []).filter((e) => isEpisodeAired(e, airing.lastAired, today));
          const allWatched = !!list && airedEps.length > 0 && airedEps.every((e) => w.has(epKey(e.season_number, e.episode_number)));
          return (
            <li key={s.season_number} className="rounded-2xl border border-line bg-surface/60">
              <button className="flex w-full items-center gap-3 p-2.5 text-left" onClick={() => toggleSeason(s.season_number)} aria-expanded={isOpen}>
                <Poster path={s.poster_path} title={s.name} size="w92" className="w-10 shrink-0" />
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 truncate text-sm font-medium">{s.name}{s.season_number === 0 && <span className="text-[11px] font-normal text-ink-muted">(not counted)</span>}</p>
                  <p className="text-xs text-ink-muted">{[s.air_date ? releaseYear(s.air_date) : null, `${s.episode_count} episode${s.episode_count === 1 ? '' : 's'}`, aired !== null && aired < s.episode_count ? `${aired} aired` : null].filter(Boolean).join(' · ')}</p>
                  {s.season_number > 0 && aired ? <div className="mt-1.5 flex items-center gap-2"><ProgressBar value={done} max={aired} className="max-w-48" /><span className="text-[11px] text-ink-muted">{done}/{aired}</span></div> : null}
                </div>
                {loadingSeason === s.season_number ? <Loader2 className="h-4 w-4 animate-spin text-ink-muted" /> : isOpen ? <ChevronDown className="h-4 w-4 text-ink-muted" /> : <ChevronRight className="h-4 w-4 text-ink-muted" />}
              </button>
              {isOpen && list && (
                <div className="border-t border-line/70 p-2.5">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2 px-1">
                    <span className="text-xs text-ink-muted">{sp?.watched ?? 0} of {sp?.aired ?? 0} aired watched</span>
                    {airedEps.length > 0 && (
                      <Button size="sm" variant={allWatched ? 'ghost' : 'secondary'} loading={busy === `s${s.season_number}`}
                        onClick={() => apply(airedEps.map((e) => ({ season: e.season_number, episode: e.episode_number })), !allWatched, `s${s.season_number}`)}>
                        {allWatched ? 'Mark season unwatched' : 'Mark season watched'}
                      </Button>
                    )}
                  </div>
                  <ul className="divide-y divide-line/60">
                    {list.map((e) => {
                      const k = epKey(e.season_number, e.episode_number);
                      const on = w.has(k);
                      const airedEp = isEpisodeAired(e, airing.lastAired, today);
                      return (
                        <li key={k}>
                          <label className={clsx('flex items-center gap-3 px-1 py-2 text-sm', airedEp ? 'cursor-pointer' : 'opacity-50')}>
                            <input type="checkbox" className="h-4 w-4 accent-amber" checked={on} disabled={!airedEp || busy !== null}
                              onChange={() => apply([{ season: e.season_number, episode: e.episode_number }], !on, k)} />
                            <span className="w-10 shrink-0 text-xs text-ink-muted">E{e.episode_number}</span>
                            <span className="min-w-0 flex-1 truncate">{e.name ?? `Episode ${e.episode_number}`}</span>
                            <span className="shrink-0 text-[11px] text-ink-muted">{airedEp ? (e.air_date ? formatDate(e.air_date) : '') : e.air_date ? `Airs ${formatDate(e.air_date)}` : 'Not aired'}</span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
