import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import {
  airingFromDetails, airedInSeason, colors, episodeLabel, epKey, formatDate, isEpisodeAired, nextEpisode, releaseYear, seasonProgress, showProgress, timeAgo, titleHref, todayISO,
  type ContinueItem, type MovieDetails, type SeasonEpisode, type SetEpisodesResult,
} from '@cinelog/shared';
import { api } from '@/lib/supabase';
import { useAsync } from '@/lib/hooks';
import { useToast } from './toast';
import { Badge, Button, Card, Poster, Skeleton, T } from './ui';

export function ProgressBar({ value, max, width }: { value: number; max: number; width?: number | `${number}%` }) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return (
    <View style={{ height: 6, width: width ?? '100%', borderRadius: 3, backgroundColor: colors.surfaceRaised, overflow: 'hidden' }} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max, now: value }}>
      <View style={{ height: 6, width: `${pct}%`, borderRadius: 3, backgroundColor: colors.amber }} />
    </View>
  );
}

type SeasonEp = SeasonEpisode & { name: string | null };

/** Seasons → episode checklists, season + overall progress, "Mark season watched". Specials never count. */
export function EpisodeTracker({ d, onChanged }: { d: MovieDetails; onChanged?: (r: SetEpisodesResult) => void }) {
  const toast = useToast();
  const today = todayISO();
  const airing = useMemo(() => airingFromDetails(d), [d]);
  const watched = useAsync(() => api.episodes.watched(d.tmdb_id), [d.tmdb_id], { refetchOnFocus: false });
  const [open, setOpen] = useState<number | null>(null);
  const [eps, setEps] = useState<Record<number, SeasonEp[]>>({});
  const [loadingSeason, setLoadingSeason] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const w = watched.data ?? new Set<string>();
  const overall = showProgress(airing, w);
  const next = nextEpisode(airing, w);
  const seasons = d.seasons ?? [];

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const p = await api.episodes.progress(d.tmdb_id);
        if (!p || cancelled) return;
        if (p.aired_total !== overall.aired || (p.show_status ?? null) !== (airing.status ?? null)) {
          const r = await api.episodes.sync(p.movie_id, airing);
          if (!cancelled && r.logged) { toast(`Finished ${d.title} — logged to your diary`); onChanged?.(r); }
        }
      } catch { /* best effort */ }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d.tmdb_id]);

  async function toggleSeason(n: number) {
    if (open === n) return setOpen(null);
    setOpen(n);
    if (eps[n]) return;
    setLoadingSeason(n);
    try {
      const s = await api.tmdb!.season(d.tmdb_id, n);
      setEps((x) => ({ ...x, [n]: (s.episodes ?? []).map((e: any) => ({ season_number: n, episode_number: e.episode_number, air_date: e.air_date || null, name: e.name || null })) }));
    } catch (e) { toast((e as Error).message, 'error'); } finally { setLoadingSeason(null); }
  }

  async function apply(list: { season: number; episode: number }[], mark: boolean, key: string) {
    if (!list.length) return;
    setBusy(key);
    const prev = watched.data;
    const nextSet = new Set(prev ?? []);
    for (const e of list) (mark ? nextSet.add(epKey(e.season, e.episode)) : nextSet.delete(epKey(e.season, e.episode)));
    watched.setData(nextSet);
    try {
      const r = await api.episodes.set(d, list, mark, airing, todayISO());
      if (r.logged) toast(`All done with ${d.title} — logged to your diary`);
      else if (r.state === 'caught_up' && mark) toast(`Caught up on ${d.title}`, 'info');
      onChanged?.(r);
    } catch (e) { watched.setData(prev ?? null); toast((e as Error).message, 'error'); } finally { setBusy(null); }
  }

  if (!seasons.length) return null;
  return (
    <View style={{ gap: 10 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <T v="h2" style={{ fontSize: 18 }}>Episodes</T>
        {watched.data && overall.aired > 0 ? (overall.caughtUp
          ? <Badge text={d.status === 'Ended' || d.status === 'Canceled' ? '✓ Finished' : '✓ Caught up'} tone="success" />
          : next ? <T v="muted">Next: <T v="muted" style={{ color: colors.amber, fontFamily: 'Inter_600SemiBold' }}>{episodeLabel(next.season, next.episode)}</T></T> : null) : null}
      </View>
      <Card style={{ gap: 8 }}>
        {watched.loading ? <Skeleton h={14} /> : <>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><T style={{ fontSize: 14 }}>Overall</T><T v="small">{overall.watched} of {overall.aired} aired · {overall.percent}%</T></View>
          <ProgressBar value={overall.watched} max={overall.aired} />
        </>}
      </Card>
      {seasons.map((s) => {
        const list = eps[s.season_number];
        const sp = list ? seasonProgress(list, w, airing.lastAired, today) : null;
        const airedEst = airedInSeason(s, airing.lastAired);
        const done = sp ? sp.watched : [...w].filter((k) => k.startsWith(`${s.season_number}:`) && Number(k.split(':')[1]) <= (s.season_number > 0 ? airedEst : 1e9)).length;
        const aired = sp ? sp.aired : s.season_number > 0 ? airedEst : null;
        const isOpen = open === s.season_number;
        const airedEps = (list ?? []).filter((e) => isEpisodeAired(e, airing.lastAired, today));
        const allWatched = !!list && airedEps.length > 0 && airedEps.every((e) => w.has(epKey(e.season_number, e.episode_number)));
        return (
          <Card key={s.season_number} style={{ padding: 0 }}>
            <Pressable onPress={() => toggleSeason(s.season_number)} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 8 }} accessibilityState={{ expanded: isOpen }}>
              <Poster path={s.poster_path} size="w92" width={36} radius={6} />
              <View style={{ flex: 1, gap: 3 }}>
                <T style={{ fontFamily: 'Inter_600SemiBold', fontSize: 14 }} numberOfLines={1}>{s.name}{s.season_number === 0 ? ' (not counted)' : ''}</T>
                <T v="small">{[s.air_date ? releaseYear(s.air_date) : null, `${s.episode_count} ep`, aired !== null && aired < s.episode_count ? `${aired} aired` : null].filter(Boolean).join(' · ')}</T>
                {s.season_number > 0 && aired ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}><ProgressBar value={done} max={aired} width="70%" /><T v="small">{done}/{aired}</T></View> : null}
              </View>
              {loadingSeason === s.season_number ? <ActivityIndicator color={colors.amber} /> : <Ionicons name={isOpen ? 'chevron-down' : 'chevron-forward'} size={18} color={colors.textMuted} />}
            </Pressable>
            {isOpen && list ? (
              <View style={{ borderTopWidth: 1, borderColor: colors.border, padding: 8, gap: 2 }}>
                {airedEps.length > 0 ? <Button small variant={allWatched ? 'ghost' : 'secondary'} title={allWatched ? 'Mark season unwatched' : 'Mark season watched'} loading={busy === `s${s.season_number}`}
                  onPress={() => apply(airedEps.map((e) => ({ season: e.season_number, episode: e.episode_number })), !allWatched, `s${s.season_number}`)} style={{ marginBottom: 4 }} /> : null}
                {list.map((e) => {
                  const k = epKey(e.season_number, e.episode_number);
                  const on = w.has(k);
                  const airedEp = isEpisodeAired(e, airing.lastAired, today);
                  return (
                    <Pressable key={k} disabled={!airedEp || busy !== null} onPress={() => apply([{ season: e.season_number, episode: e.episode_number }], !on, k)}
                      accessibilityRole="checkbox" accessibilityState={{ checked: on, disabled: !airedEp }}
                      style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 9, opacity: airedEp ? 1 : 0.45 }}>
                      <Ionicons name={on ? 'checkbox' : 'square-outline'} size={22} color={on ? colors.amber : colors.textMuted} />
                      <T v="small" style={{ width: 30 }}>E{e.episode_number}</T>
                      <T style={{ flex: 1, fontSize: 14 }} numberOfLines={1}>{e.name ?? `Episode ${e.episode_number}`}</T>
                      <T v="small">{airedEp ? (e.air_date ? formatDate(e.air_date) : '') : e.air_date ? `Airs ${formatDate(e.air_date)}` : 'Not aired'}</T>
                    </Pressable>
                  );
                })}
              </View>
            ) : null}
          </Card>
        );
      })}
    </View>
  );
}

/** One "Continue Watching" row (series → next episode; movie → Mark watched = diary today). */
export function ContinueRow({ item, onDone }: { item: ContinueItem; onDone?: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const open = () => router.push(titleHref(item.movie.tmdb_id, item.movie.media_type));
  async function finish() {
    if (!item.watchlist_id) return;
    setBusy(true);
    try { await api.watchlist.markWatched(item.watchlist_id); toast(`${item.movie.title} added to your diary (today)`); onDone?.(); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  }
  return (
    <Card style={{ flexDirection: 'row', gap: 12, padding: 10 }}>
      <Pressable onPress={open}><Poster path={item.movie.poster_path} size="w154" width={56} radius={8} /></Pressable>
      <View style={{ flex: 1, gap: 4 }}>
        <Pressable onPress={open}><T style={{ fontFamily: 'Inter_600SemiBold' }} numberOfLines={1}>{item.movie.title}</T></Pressable>
        <T v="small">{item.kind === 'tv' ? 'Series' : 'Movie'} · {timeAgo(item.activity)}</T>
        {item.kind === 'tv' ? <>
          <T style={{ fontSize: 14 }}>{item.next ? <>Next: <T style={{ color: colors.amber, fontFamily: 'Inter_600SemiBold', fontSize: 14 }}>{episodeLabel(item.next.season, item.next.episode)}</T></> : item.caughtUp ? 'Caught up · waiting for new episodes' : 'Open to track episodes'}</T>
          {item.aired ? <View style={{ gap: 3 }}><ProgressBar value={item.watched ?? 0} max={item.aired} /><T v="small">{item.watched ?? 0} of {item.aired} episodes</T></View> : null}
        </> : <Button small variant="lavender" icon="checkmark-circle-outline" title="Mark watched" loading={busy} onPress={finish} style={{ alignSelf: 'flex-start' }} />}
      </View>
    </Card>
  );
}
