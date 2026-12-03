import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { colors, filterByRange, NO_DATE_LABEL, releaseYear, timeAgo, titleHref, titleKey, type MediaType } from '@cinelog/shared';
import { api } from '@/lib/supabase';
import { useAsync } from '@/lib/hooks';
import { useSession } from '@/lib/session';
import { Grid, MovieSearch, MovieTile, QuickAddSheet, SeriesTag } from '@/components/movies';
import { useToast } from '@/components/toast';
import { Avatar, Button, Card, Empty, ErrorText, Poster, PosterGridSkeleton, Screen, SectionHeader, Skeleton, Stars, T } from '@/components/ui';
import { GuestBanner } from '@/components/guest';
import { ContinueRow } from '@/components/episodes';

function Stat({ label, value, tint }: { label: string; value: number; tint: string }) {
  return <Card style={{ flex: 1, minWidth: '45%', gap: 4, borderColor: tint + '44' }}><T v="h1" style={{ fontSize: 26 }}>{value}</T><T v="small">{label}</T></Card>;
}

export default function Home() {
  const router = useRouter();
  const toast = useToast();
  const { profile } = useSession();
  const [quick, setQuick] = useState(false);
  const core = useAsync(async () => { const [history, watchlist] = await Promise.all([api.diary.all(), api.watchlist.list()]); return { history, watchlist }; }, []);
  const social = useAsync(async () => { const [activity, recs] = await Promise.all([api.friends.activity(10), api.recommendations.received({ pendingOnly: true, limit: 8 })]); return { activity, recs }; }, []);
  const forYou = useAsync(() => api.suggestions.forYou(12), [], { refetchOnFocus: false });
  const cont = useAsync(() => api.continueWatching(), []);
  const h = core.data?.history ?? []; const w = core.data?.watchlist ?? [];
  const openMovie = (id: number, type?: MediaType | null) => router.push(titleHref(id, type));

  return (
    <Screen refresh={<RefreshControl tintColor={colors.amber} refreshing={core.refreshing} onRefresh={() => { cont.reload('silent'); core.reload('refresh'); social.reload('silent'); forYou.reload('silent'); }} />}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between' }}>
        <View><T v="accent">Good to see you,</T>{profile ? <T v="h1">{profile.is_guest ? 'Guest' : `@${profile.username}`}</T> : <Skeleton h={30} w={160} />}</View>
        <Button small icon="add" title="Quick Add" onPress={() => setQuick(true)} />
      </View>
      {profile?.is_guest && <GuestBanner />}
      <MovieSearch autoFocus={false} hint={false} overviewLines={3} onSelect={(m) => openMovie(m.tmdb_id, m.media_type)} />
      {core.error && <ErrorText msg={core.error} onRetry={() => core.reload()} />}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
        {core.loading ? [0, 1, 2, 3].map((i) => <Skeleton key={i} h={80} w="47%" r={18} />) : <>
          <Stat label="Titles watched" value={h.length} tint={colors.amber} />
          <Stat label="In watchlist" value={w.length} tint={colors.lavender} />
          <Stat label="This month" value={filterByRange(h, 'month').length} tint={colors.success} />
          <Stat label="Recs waiting" value={social.data?.recs.length ?? 0} tint={colors.notify} />
        </>}
      </View>

      {cont.data?.length ? <>
        <SectionHeader title="Continue watching" action="See all" onAction={() => router.push('/continue')} />
        {cont.data.slice(0, 3).map((i) => <ContinueRow key={`${i.kind}:${i.movie.tmdb_id}`} item={i} onDone={() => { cont.reload('silent'); core.reload('silent'); }} />)}
      </> : null}

      <SectionHeader title="For You" />
      {forYou.error ? <ErrorText msg={forYou.error} onRetry={() => forYou.reload()} />
        : forYou.loading ? <PosterGridSkeleton n={3} />
        : !forYou.data?.items.length ? <Empty icon="sparkles-outline" title="No suggestions yet" body="Rate a few movies or series and we'll find more like them." />
        : <>
            <T v="small" style={{ marginTop: -8 }}>{forYou.data.source === 'history' ? 'Movies and series based on what you rated highly or watched recently.' : 'Trending movies and series this week. Rate titles to personalise this.'}</T>
            <Grid>{forYou.data.items.map((m) => <MovieTile key={titleKey(m.media_type, m.tmdb_id)} title={m.title} poster={m.poster_path} mediaType={m.media_type}
              sub={m.because.length ? `Because you liked ${m.because[0]}` : releaseYear(m.release_date)} onPress={() => openMovie(m.tmdb_id, m.media_type)} />)}</Grid>
          </>}

      <SectionHeader title="Recently watched" action="See all" onAction={() => router.push('/(tabs)/diary')} />
      {core.loading ? <PosterGridSkeleton n={3} /> : !h.length ? <Empty icon="book-outline" title="Your diary is empty" body="Log a movie you've watched." action={<Button small title="Log a movie" onPress={() => setQuick(true)} />} />
        : <Grid>{h.slice(0, 6).map((e) => <MovieTile key={e.id} title={e.title} poster={e.poster_path} sub={e.watched_on ?? NO_DATE_LABEL} rating={e.rating} mediaType={e.media_type} onPress={() => openMovie(e.tmdb_id, e.media_type)} />)}</Grid>}

      <SectionHeader title="Added to watchlist" action="See all" onAction={() => router.push('/(tabs)/watchlist')} />
      {core.loading ? <PosterGridSkeleton n={3} /> : !w.length ? <Empty icon="bookmark-outline" title="Nothing queued up" body="Search and save movies and series for later." />
        : <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 12 }}>
            {w.slice(0, 10).map((e) => <Pressable key={e.id} style={{ width: 110 }} onPress={() => openMovie(e.movie.tmdb_id, e.movie.media_type)}><View><Poster path={e.movie.poster_path} size="w185" />{e.movie.media_type === 'tv' ? <SeriesTag style={{ position: 'absolute', top: 6, right: 6 }} /> : null}</View><T numberOfLines={1} style={{ fontSize: 13, marginTop: 6 }}>{e.movie.title}</T>
              {e.recommender && <T v="small" style={{ color: colors.lavender }} numberOfLines={1}>by @{e.recommender.username}</T>}</Pressable>)}
          </ScrollView>}

      <SectionHeader title="Friends' activity" />
      {social.loading ? <Skeleton h={60} r={16} /> : !social.data?.activity.length ? <Empty icon="people-outline" title="It's quiet here" body="Add friends to see what they watch." action={<Button small variant="secondary" title="Find friends" onPress={() => router.push('/(tabs)/friends')} />} />
        : social.data.activity.map((a) => (
          <Pressable key={a.id} onPress={() => router.push(`/user/${a.user.username}`)}>
            <Card style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 10 }}>
              <Avatar url={a.user.avatar_url} name={a.user.username} size={36} />
              <View style={{ flex: 1 }}><T style={{ fontSize: 14 }}><T style={{ fontFamily: 'Inter_600SemiBold', fontSize: 14 }}>@{a.user.username}</T> watched {a.title}{a.media_type === 'tv' ? ' (series)' : ''}</T>
                <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>{a.rating ? <Stars value={a.rating} size={10} /> : null}<T v="small">{timeAgo(a.created_at)}</T></View></View>
              <Poster path={a.poster_path} size="w92" width={34} radius={6} />
            </Card>
          </Pressable>))}

      <SectionHeader title="Recommended by friends" />
      {social.loading ? <Skeleton h={60} r={16} /> : !social.data?.recs.length ? <Empty icon="gift-outline" title="No recommendations yet" body="Friends can recommend movies and series in chat." />
        : social.data.recs.map((r) => (
          <Card key={r.id} style={{ flexDirection: 'row', gap: 12, padding: 10, alignItems: 'center' }}>
            <Pressable onPress={() => openMovie(r.movie.tmdb_id, r.movie.media_type)}><Poster path={r.movie.poster_path} size="w154" width={50} radius={8} /></Pressable>
            <View style={{ flex: 1 }}><T style={{ fontFamily: 'Inter_600SemiBold' }}>{r.movie.title} <T v="muted">({releaseYear(r.movie.release_date)})</T></T>
              <T v="small" style={{ color: colors.lavender }}>{r.movie.media_type === 'tv' ? 'Series · ' : ''}from @{r.sender?.username}</T>{r.message ? <T v="small" numberOfLines={2}>“{r.message}”</T> : null}</View>
            <Button small icon="add" variant="secondary" onPress={async () => {
              try { const res = await api.watchlist.addFromRecommendation(r.id); toast(res.status === 'exists' ? 'Already in your watchlist' : `Added ${r.movie.title}`, res.status === 'exists' ? 'info' : 'success'); social.reload('silent'); core.reload('silent'); }
              catch (e) { toast((e as Error).message, 'error'); }
            }} />
          </Card>))}
      <QuickAddSheet visible={quick} onClose={() => setQuick(false)} onChanged={() => { core.reload('silent'); forYou.reload('silent'); }} />
    </Screen>
  );
}
