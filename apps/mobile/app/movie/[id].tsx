import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Alert, Linking, Pressable, ScrollView, View } from 'react-native';
import {
  backdropUrl, colors, formatDate, formatRating, formatTmdbScore, posterUrl, releaseYear, rentOrBuy, resolveWikipediaUrl,
  type BlogPost, type MovieDetails, type WatchProvider, type WatchProviders,
} from '@cinelog/shared';
import { api } from '@/lib/supabase';
import { useAsync } from '@/lib/hooks';
import { useSession } from '@/lib/session';
import { Loading, WatchedSheet } from '@/components/movies';
import { BlogEditorSheet, BlogPostCard } from '@/components/blog';
import { useToast } from '@/components/toast';
import { Avatar, Badge, Button, Card, Empty, ErrorText, Poster, Screen, SectionHeader, Skeleton, Stars, T } from '@/components/ui';

function Logo({ p, sub }: { p: WatchProvider; sub?: string }) {
  const uri = posterUrl(p.logo_path, 'w92');
  return (
    <View style={{ width: 64, alignItems: 'center', gap: 4 }}>
      {uri ? <Image source={{ uri }} style={{ width: 46, height: 46, borderRadius: 12 }} /> : <View style={{ width: 46, height: 46, borderRadius: 12, backgroundColor: colors.surfaceRaised }} />}
      <T v="small" numberOfLines={2} style={{ textAlign: 'center', fontSize: 10 }}>{p.provider_name}</T>
      {sub ? <T v="small" style={{ fontSize: 10, color: colors.lavender }}>{sub}</T> : null}
    </View>
  );
}

/** India availability; hidden entirely when TMDB has no IN data. */
function WhereToWatch({ providers }: { providers: WatchProviders | null }) {
  if (!providers) return null;
  const rb = rentOrBuy(providers);
  const Row = ({ label, items }: { label: string; items: (WatchProvider & { kinds?: string[] })[] }) => items.length ? (
    <View style={{ gap: 8 }}>
      <T v="small" style={{ letterSpacing: 0.8 }}>{label.toUpperCase()}</T>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>{items.map((p) => <Logo key={p.provider_id} p={p} sub={p.kinds?.join(' · ')} />)}</View>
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
      <T v="small" style={{ fontSize: 10 }}>Availability from TMDB, powered by JustWatch.</T>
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

export default function MovieScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const tmdbId = Number(id);
  const toast = useToast();
  const valid = Number.isInteger(tmdbId) && tmdbId > 0;
  const details = useAsync(() => (valid ? api.titles.details(tmdbId, 'movie') : Promise.reject(new Error('Movie not found'))), [tmdbId], { refetchOnFocus: false });
  const mine = useAsync(() => (valid ? api.titles.myStatus(tmdbId) : Promise.resolve(null)), [tmdbId]);
  const [logging, setLogging] = useState(false);
  const [adding, setAdding] = useState(false);
  const [wiki, setWiki] = useState(false);

  if (details.loading) return <Loading />;
  if (details.error || !details.data) return <Screen><Empty icon="film-outline" title="Couldn't load this movie" body={details.error ?? undefined} action={<Button small title="Retry" onPress={() => details.reload()} />} /></Screen>;
  const d = details.data;
  const score = formatTmdbScore(d.vote_average);
  const backdrop = backdropUrl(d.backdrop_path, 'w780');
  const m = mine.data;
  const lastRated = m?.diary.find((x) => x.rating !== null);

  async function openWikipedia() {
    setWiki(true);
    try {
      const { url } = await resolveWikipediaUrl({ wikidataId: d.wikidata_id, title: d.title, year: releaseYear(d.release_date), mediaType: d.media_type });
      await Linking.openURL(url);
    } catch { toast('Could not open Wikipedia', 'error'); } finally { setWiki(false); }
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
            <T v="muted">{[releaseYear(d.release_date), d.runtime ? `${Math.floor(d.runtime / 60)}h ${d.runtime % 60}m` : null].filter(Boolean).join(' · ')}</T>
            {score ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}><Ionicons name="star" size={14} color={colors.amber} /><T style={{ color: colors.amber, fontSize: 14 }}>{score}</T><T v="small">/10 TMDB</T></View> : null}
          </View>
        </View>
        {d.tagline ? <T v="accent">{d.tagline}</T> : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>{d.genres.map((g) => <Badge key={g} text={g} tone="lavender" />)}</View>
        {d.directors.length ? <T v="muted">Directed by <T v="muted" style={{ color: colors.text }}>{d.directors.join(', ')}</T></T> : null}
        <T style={{ lineHeight: 22 }}>{d.overview ?? 'No overview available.'}</T>
        {m && (m.watchlist || m.diary.length > 0) ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            {m.watchlist ? <Badge text="✓ In your watchlist" tone="amber" /> : null}
            {m.diary.length ? <Badge text={`Watched ${m.diary.length}× · last ${formatDate(m.diary[0].watched_on)}`} tone="success" /> : null}
            {lastRated ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}><Stars value={lastRated.rating} size={12} /><T v="small">{formatRating(lastRated.rating)}</T></View> : null}
          </View>
        ) : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {!m?.watchlist ? <Button small icon="bookmark-outline" title="Watchlist" loading={adding} onPress={addToWatchlist} /> : null}
          <Button small variant="lavender" icon="eye-outline" title={m?.diary.length ? 'Log rewatch' : 'Log as watched'} onPress={() => setLogging(true)} />
          <Button small variant="secondary" icon="globe-outline" title="Wikipedia" loading={wiki} onPress={openWikipedia} />
        </View>

        <WhereToWatch providers={d.providers} />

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
        <T v="small" style={{ fontSize: 10 }}>Movie data from TMDB. This product uses the TMDB API but is not endorsed or certified by TMDB.</T>
      </View>

      <WatchedSheet visible={logging} onClose={() => setLogging(false)} title={`Log “${d.title}”`} submitLabel="Add to diary"
        onSubmit={async (v) => {
          if (m?.watchlist) await api.watchlist.markWatched(m.watchlist.id, v); else await api.diary.log(d, v);
          toast(`${d.title} added to your diary`); mine.reload('silent');
        }} />
    </Screen>
  );
}
