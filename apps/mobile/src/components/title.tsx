import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, Linking, Pressable, ScrollView, View } from 'react-native';
import {
  backdropUrl, colors, formatDate, lastWatchedOn, formatRating, formatTmdbScore, posterUrl, releaseYear, rentOrBuy, resolveProviderLink, resolveWikipediaUrl, seasonsLabel, seriesStatusLabel,
  type BlogPost, type MediaType, type MovieDetails, type ProviderLink, type WatchLinkMap, type WatchProvider, type WatchProviders,
} from '@cinelog/shared';
import { api } from '@/lib/supabase';
import { useAsync } from '@/lib/hooks';
import { useSession } from '@/lib/session';
import { Loading, WatchedSheet } from './movies';
import { BlogEditorSheet, BlogPostCard } from './blog';
import { EpisodeTracker } from './episodes';
import { useToast } from './toast';
import { Avatar, Badge, Button, Card, Empty, ErrorText, Poster, Screen, SectionHeader, Skeleton, Stars, T } from './ui';

function Logo({ p, sub, link }: { p: WatchProvider; sub?: string; link?: ProviderLink | null }) {
  const uri = posterUrl(p.logo_path, 'w92');
  return (
    <Pressable disabled={!link} onPress={() => link && Linking.openURL(link.url).catch(() => {})} accessibilityRole="link"
      accessibilityLabel={link ? (link.kind === 'direct' ? `Open on ${p.provider_name}` : `Search ${p.provider_name}`) : p.provider_name}
      style={({ pressed }) => [{ width: 64, alignItems: 'center', gap: 4 }, pressed && { opacity: 0.6 }]}>
      {uri ? <Image source={{ uri }} style={{ width: 46, height: 46, borderRadius: 12 }} /> : <View style={{ width: 46, height: 46, borderRadius: 12, backgroundColor: colors.surfaceRaised }} />}
      <T v="small" numberOfLines={2} style={{ textAlign: 'center', fontSize: 10 }}>{p.provider_name}</T>
      {sub ? <T v="small" style={{ fontSize: 10, color: colors.lavender }}>{sub}</T> : null}
    </Pressable>
  );
}

/** India availability; each logo opens the title on that platform (direct link → platform search → TMDB). Hidden when TMDB has no IN data. */
function WhereToWatch({ providers, d }: { providers: WatchProviders | null; d: MovieDetails }) {
  const [links, setLinks] = useState<WatchLinkMap | null>(null);
  useEffect(() => {
    if (!providers) return;
    let alive = true;
    api.titles.watchLinks(d).then((l) => { if (alive) setLinks(l); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d.tmdb_id, d.media_type, !!providers]);
  if (!providers) return null;
  const rb = rentOrBuy(providers);
  const link = (p: WatchProvider) => resolveProviderLink(p, d.title, links, providers.link);
  const Row = ({ label, items }: { label: string; items: (WatchProvider & { kinds?: string[] })[] }) => items.length ? (
    <View style={{ gap: 8 }}>
      <T v="small" style={{ letterSpacing: 0.8 }}>{label.toUpperCase()}</T>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>{items.map((p) => <Logo key={p.provider_id} p={p} sub={p.kinds?.join(' · ')} link={link(p)} />)}</View>
    </View>
  ) : null;
  return (
    <Card style={{ gap: 14 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <T v="h3">Where to watch <T v="muted">· India</T></T>
        {providers.link ? <Pressable onPress={() => Linking.openURL(providers.link!)} hitSlop={8}><T v="small" style={{ color: colors.lavender }}>All offers</T></Pressable> : null}
      </View>
      <Row label="Stream" items={providers.stream} />
      <Row label="Free" items={providers.free} />
      <Row label="Rent or buy" items={rb} />
      <T v="small" style={{ fontSize: 10 }}>Tap a logo to open it there. Availability from TMDB, powered by JustWatch.</T>
    </Card>
  );
}

function Posts({ d }: { d: MovieDetails }) {
  const toast = useToast();
  const router = useRouter();
  const { profile } = useSession();
  const posts = useAsync(() => api.blogs.forTitle(d.tmdb_id, d.media_type ?? 'movie'), [d.tmdb_id]);
  const [writing, setWriting] = useState(false);
  const [editing, setEditing] = useState<BlogPost | null>(null);
  const isGuest = !!profile?.is_guest;
  const remove = (p: BlogPost) => Alert.alert('Delete this post?', '', [{ text: 'Cancel' }, { text: 'Delete', style: 'destructive', onPress: async () => {
    try { await api.blogs.remove(p.id); posts.setData((xs) => xs?.filter((x) => x.id !== p.id) ?? null); toast('Post deleted'); } catch (e) { toast((e as Error).message, 'error'); }
  } }]);
  return (
    <View style={{ gap: 12 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <T v="h2" style={{ fontSize: 18 }}>Posts</T>
        {isGuest ? <Pressable onPress={() => router.push('/claim')}><T v="small" style={{ color: colors.lavender }}>Create an account to write</T></Pressable>
          : <Button small icon="create-outline" title="Write a post" onPress={() => { setEditing(null); setWriting(true); }} />}
      </View>
      {posts.error ? <ErrorText msg={posts.error} onRetry={() => posts.reload()} />
        : posts.loading ? <Skeleton h={90} r={16} />
        : !posts.data?.length ? <T v="muted" style={{ textAlign: 'center', paddingVertical: 12 }}>No posts you can see yet.</T>
        : posts.data.map((p) => <BlogPostCard key={`${p.id}:${p.updated_at}`} post={p} mine={p.author_id === profile?.id}
            onEdit={() => { setEditing(p); setWriting(true); }} onDelete={() => remove(p)} />)}
      <BlogEditorSheet visible={writing} onClose={() => setWriting(false)} movie={d} editing={editing}
        onSaved={(saved) => posts.setData((xs) => editing ? (xs ?? []).map((x) => (x.id === saved.id ? saved : x)) : [saved, ...(xs ?? [])])} />
    </View>
  );
}

/** Movie or series page (shared by app/movie/[id] and app/tv/[id]). */
export function TitleScreen({ mediaType }: { mediaType: MediaType }) {
  const { id } = useLocalSearchParams<{ id: string }>();
  const tmdbId = Number(id);
  const toast = useToast();
  const isTv = mediaType === 'tv';
  const noun = isTv ? 'series' : 'movie';
  const valid = Number.isInteger(tmdbId) && tmdbId > 0;
  const details = useAsync(() => (valid ? api.titles.details(tmdbId, mediaType) : Promise.reject(new Error(`${isTv ? 'Series' : 'Movie'} not found`))), [tmdbId, mediaType], { refetchOnFocus: false });
  const mine = useAsync(() => (valid ? api.titles.myStatus(tmdbId, mediaType) : Promise.resolve(null)), [tmdbId, mediaType]);
  const [logging, setLogging] = useState(false);
  const [adding, setAdding] = useState(false);
  const [wiki, setWiki] = useState(false);

  if (details.loading) return <Loading />;
  if (details.error || !details.data) return <Screen><Empty icon="film-outline" title={`Couldn't load this ${noun}`} body={details.error ?? undefined} action={<Button small title="Retry" onPress={() => details.reload()} />} /></Screen>;
  const d = details.data;
  const score = formatTmdbScore(d.vote_average);
  const backdrop = backdropUrl(d.backdrop_path, 'w780');
  const m = mine.data;
  const lastRated = m?.diary.find((x) => x.rating !== null);
  const status = seriesStatusLabel(d.status);
  const counts = seasonsLabel(d.number_of_seasons, d.number_of_episodes);

  async function openWikipedia() {
    setWiki(true);
    try {
      const { url } = await resolveWikipediaUrl({ wikidataId: d.wikidata_id, title: d.title, year: releaseYear(d.release_date), mediaType: d.media_type });
      await Linking.openURL(url);
    } catch { toast('Could not open Wikipedia', 'error'); } finally { setWiki(false); }
  }
  async function startWatching() {
    setAdding(true);
    try {
      if (mine.data?.watchlist) await api.watchlist.setStatus(mine.data.watchlist.id, 'currently_watching');
      else await api.watchlist.add(d, 'currently_watching');
      toast(`Watching ${d.title}`); mine.reload('silent');
    } catch (e) { toast((e as Error).message, 'error'); } finally { setAdding(false); }
  }
  async function finishWatching() {
    if (!mine.data?.watchlist) return;
    setAdding(true);
    try { await api.watchlist.markWatched(mine.data.watchlist.id); toast(`${d.title} added to your diary (today)`); mine.reload('silent'); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setAdding(false); }
  }
  async function addToWatchlist() {
    setAdding(true);
    try { const r = await api.watchlist.add(d); toast(r.status === 'exists' ? 'Already in your watchlist' : `Added ${d.title}`, r.status === 'exists' ? 'info' : 'success'); mine.reload('silent'); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setAdding(false); }
  }

  return (
    <Screen padded={false}>
      <Stack.Screen options={{ title: d.title }} />
      {backdrop ? <Image source={{ uri: backdrop }} style={{ width: '100%', aspectRatio: 16 / 9, opacity: 0.45 }} contentFit="cover" /> : <View style={{ height: 40 }} />}
      <View style={{ padding: 16, gap: 16, marginTop: backdrop ? -70 : 0 }}>
        <View style={{ flexDirection: 'row', gap: 14 }}>
          <Poster path={d.poster_path} size="w342" width={110} />
          <View style={{ flex: 1, gap: 6, justifyContent: 'flex-end' }}>
            <T v="h1" style={{ fontSize: 24 }}>{d.title}</T>
            <T v="muted">{[releaseYear(d.release_date), d.runtime ? (isTv ? `~${d.runtime}m / episode` : `${Math.floor(d.runtime / 60)}h ${d.runtime % 60}m`) : null].filter(Boolean).join(' · ')}</T>
            {isTv ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                <Badge text="Series" tone="amber" />
                {status ? <Badge text={status} tone={status === 'Returning' || status === 'In production' ? 'success' : 'muted'} /> : null}
              </View>
            ) : null}
            {isTv && counts ? <T v="small">{counts}</T> : null}
            {score ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}><Ionicons name="star" size={14} color={colors.amber} /><T style={{ color: colors.amber, fontSize: 14 }}>{score}</T><T v="small">/10 TMDB</T></View> : null}
          </View>
        </View>
        {d.tagline ? <T v="accent">{d.tagline}</T> : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>{d.genres.map((g) => <Badge key={g} text={g} tone="lavender" />)}</View>
        {d.directors.length ? <T v="muted">Directed by <T v="muted" style={{ color: colors.text }}>{d.directors.join(', ')}</T></T> : null}
        {isTv && d.creators?.length ? <T v="muted">Created by <T v="muted" style={{ color: colors.text }}>{d.creators.join(', ')}</T></T> : null}
        {isTv && d.networks?.length ? <T v="small">{d.networks.slice(0, 2).join(', ')}</T> : null}
        <T style={{ lineHeight: 22 }}>{d.overview ?? 'No overview available.'}</T>
        {m && (m.watchlist || m.diary.length > 0) ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            {m.watchlist ? <Badge text={m.watchlist.status === 'currently_watching' ? '▶ Watching' : '✓ In your watchlist'} tone="amber" /> : null}
            {m.diary.length ? <Badge text={`Watched ${m.diary.length}×${lastWatchedOn(m.diary) ? ` · last ${formatDate(lastWatchedOn(m.diary))}` : ''}`} tone="success" /> : null}
            {lastRated ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}><Stars value={lastRated.rating} size={12} /><T v="small">{formatRating(lastRated.rating)}</T></View> : null}
          </View>
        ) : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {!m?.watchlist ? <Button small icon="bookmark-outline" title="Watchlist" loading={adding} onPress={addToWatchlist} /> : null}
          {!isTv && m && m.watchlist?.status !== 'currently_watching' ? <Button small variant="secondary" icon="play-outline" title="Start watching" loading={adding} onPress={startWatching} /> : null}
          {!isTv && m?.watchlist?.status === 'currently_watching' ? <Button small variant="secondary" icon="checkmark-circle-outline" title="Mark watched" loading={adding} onPress={finishWatching} /> : null}
          <Button small variant="lavender" icon="eye-outline" title={m?.diary.length ? 'Log rewatch' : 'Log as watched'} onPress={() => setLogging(true)} />
          <Button small variant="secondary" icon="globe-outline" title="Wikipedia" loading={wiki} onPress={openWikipedia} />
        </View>

        <WhereToWatch providers={d.providers} d={d} />

        {isTv ? <EpisodeTracker d={d} onChanged={() => mine.reload('silent')} /> : null}

        {d.cast.length ? <>
          <SectionHeader title="Cast" />
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 14 }}>
            {d.cast.map((c) => (
              <View key={c.id} style={{ width: 80, alignItems: 'center', gap: 4 }}>
                <Avatar url={posterUrl(c.profile_path, 'w185')} name={c.name} size={64} />
                <T v="small" numberOfLines={2} style={{ textAlign: 'center', color: colors.text }}>{c.name}</T>
                {c.character ? <T v="small" numberOfLines={2} style={{ textAlign: 'center', fontSize: 10 }}>{c.character}</T> : null}
              </View>
            ))}
          </ScrollView>
        </> : null}

        <Posts d={d} />
        <T v="small" style={{ fontSize: 10 }}>{isTv ? 'Series' : 'Movie'} data from TMDB. This product uses the TMDB API but is not endorsed or certified by TMDB.</T>
      </View>

      <WatchedSheet visible={logging} onClose={() => setLogging(false)} title={`Log “${d.title}”`} submitLabel="Add to diary"
        onSubmit={async (v) => {
          if (m?.watchlist) await api.watchlist.markWatched(m.watchlist.id, v); else await api.diary.log(d, v);
          toast(`${d.title} added to your diary`); mine.reload('silent');
        }} />
    </Screen>
  );
}
