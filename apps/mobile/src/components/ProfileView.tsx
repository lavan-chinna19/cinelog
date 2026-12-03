import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Alert, View } from 'react-native';
import { colors, episodeLabel, formatDate, titleHref, type Profile, type SeriesProgress } from '@cinelog/shared';
import { api } from '@/lib/supabase';
import { useAsync } from '@/lib/hooks';
import { Grid, MovieTile } from './movies';
import { BlogPostCard } from './blog';
import { useToast } from './toast';
import { Avatar, Badge, Button, Card, Chips, Empty, PosterGridSkeleton, Screen, T } from './ui';

const PRIVACY = { public: 'Public', friends: 'Friends only', private: 'Private' };

export function ProfileView({ profile, isMe }: { profile: Profile; isMe: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const summary = useAsync(() => api.profiles.summary(profile.id), [profile.id]);
  const s = summary.data;
  const recent = useAsync(async () => (s?.can_view_activity || isMe ? (await api.diary.page({ userId: profile.id, pageSize: 9 })).items : []), [profile.id, s?.can_view_activity]);
  const [tab, setTab] = useState<'diary' | 'watchlist'>('diary');
  // Same visibility rule as the diary (RLS: can_view_activity); guests are never visible.
  const wl = useAsync(async () => {
    if (tab !== 'watchlist' || !(s?.can_view_activity || isMe)) return null;
    const [items, progress] = await Promise.all([api.watchlist.list({ userId: profile.id }), api.episodes.progressFor(profile.id).catch(() => [] as SeriesProgress[])]);
    return { items, progress: new Map(progress.map((p) => [p.tmdb_id, p])) };
  }, [profile.id, tab, s?.can_view_activity]);
  async function act(fn: () => Promise<unknown>, msg: string) { setBusy(true); try { await fn(); toast(msg); summary.reload('silent'); } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); } }
  const f = s?.friendship;
  // RLS returns only the posts this viewer may read (author's privacy: public / friends / private).
  const posts = useAsync(() => api.blogs.byAuthor(profile.id), [profile.id, f?.status]);

  return (
    <Screen>
      <Card style={{ alignItems: 'center', gap: 8, paddingVertical: 22 }}>
        <Avatar url={profile.avatar_url} name={profile.username} size={96} />
        <T v="h1" style={{ fontSize: 24 }}>@{profile.username}</T>
        {profile.display_name ? <T v="accent">{profile.display_name}</T> : null}
        <Badge text={PRIVACY[profile.privacy]} />
        <T v="muted" style={{ textAlign: 'center' }}>{profile.bio || (isMe ? 'Add a bio in settings.' : 'No bio yet.')}</T>
        {s?.favourite_genres?.length ? <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap', justifyContent: 'center' }}>{s.favourite_genres.map((g) => <Badge key={g} text={g} tone="lavender" />)}</View> : null}
        <View style={{ flexDirection: 'row', width: '100%', marginTop: 10, borderTopWidth: 1, borderColor: colors.border, paddingTop: 14 }}>
          {([['Watched', s?.watched_count], ['Watchlist', s?.watchlist_count], ['Friends', s?.friends_count]] as const).map(([l, v]) => (
            <View key={l} style={{ flex: 1, alignItems: 'center' }}><T v="h2">{v ?? (s ? '—' : '…')}</T><T v="small">{l}</T></View>))}
        </View>
        <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
          {isMe ? <Button small variant="secondary" icon="create-outline" title="Edit profile" onPress={() => router.push('/settings')} />
            : !s ? null
            : f?.status === 'accepted' ? <>
                <Button small icon="chatbubble-outline" title="Message" onPress={async () => router.push(`/chat/${await api.messages.open(profile.id)}`)} />
                <Button small variant="ghost" icon="person-remove-outline" onPress={() => Alert.alert('Remove friend?', '', [{ text: 'Cancel' }, { text: 'Remove', style: 'destructive', onPress: () => act(() => api.friends.remove(f.id), 'Friend removed') }])} />
              </>
            : f?.direction === 'incoming' ? <Button small title="Accept request" loading={busy} onPress={() => act(() => api.friends.respond(f.id, true), 'Friend added')} />
            : f?.direction === 'outgoing' ? <Button small variant="secondary" title="Requested · Cancel" loading={busy} onPress={() => act(() => api.friends.remove(f.id), 'Request cancelled')} />
            : <Button small icon="person-add-outline" title="Add friend" loading={busy} onPress={() => act(() => api.friends.request(profile.id), 'Request sent')} />}
        </View>
      </Card>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <T v="h2" style={{ fontSize: 18 }}>{tab === 'watchlist' ? 'Watchlist' : isMe ? 'Recently watched' : 'Diary'}</T>
        <View><Chips<'diary' | 'watchlist'> value={tab} onChange={setTab} options={[{ id: 'diary', label: 'Diary' }, { id: 'watchlist', label: 'Watchlist' }]} /></View>
      </View>
      {summary.loading || (tab === 'diary' ? recent.loading : wl.loading) ? <PosterGridSkeleton n={3} />
        : !s?.can_view_activity && !isMe ? <Empty icon="lock-closed-outline" title={tab === 'watchlist' ? 'This watchlist is private' : 'This diary is private'} body={profile.privacy === 'friends' ? 'Become friends to see what they watch.' : undefined} />
        : tab === 'diary'
          ? (!recent.data?.length ? <Empty title="No movies logged yet" />
            : <Grid>{recent.data.map((e) => <MovieTile key={e.id} title={e.title} poster={e.poster_path} sub={formatDate(e.watched_on)} rating={e.rating} mediaType={e.media_type} onPress={() => router.push(titleHref(e.tmdb_id, e.media_type))} />)}</Grid>)
          : !wl.data?.items.length ? <Empty icon="bookmark-outline" title="Nothing on the watchlist yet" />
          : <Grid>{wl.data.items.map((e) => {
              const isTv = e.movie.media_type === 'tv';
              const p = isTv ? wl.data!.progress.get(e.movie.tmdb_id) : undefined;
              const sub = isTv && p && p.watched_count > 0
                ? (p.state === 'caught_up' ? 'Caught up' : p.aired_total ? `${p.aired_watched}/${p.aired_total} eps${p.last_season != null && p.last_episode != null ? ` · ${episodeLabel(p.last_season, p.last_episode)}` : ''}` : `${p.watched_count} eps`)
                : `${isTv ? 'Series' : 'Movie'}${e.status === 'currently_watching' ? ' · Watching' : ''}`;
              return <MovieTile key={e.id} title={e.movie.title} poster={e.movie.poster_path} sub={sub} mediaType={e.movie.media_type} badge={e.status === 'currently_watching' ? 'Watching' : undefined}
                onPress={() => router.push(titleHref(e.movie.tmdb_id, e.movie.media_type))} />;
            })}</Grid>}
      <T v="h2" style={{ fontSize: 18 }}>Posts</T>
      {posts.loading ? <PosterGridSkeleton n={2} />
        : !posts.data?.length
          ? <Empty icon={!isMe && profile.privacy !== 'public' && !(profile.privacy === 'friends' && f?.status === 'accepted') ? 'lock-closed-outline' : 'create-outline'}
              title={isMe || profile.privacy === 'public' || (profile.privacy === 'friends' && f?.status === 'accepted') ? 'No posts yet' : 'Posts are hidden'}
              body={isMe ? (profile.is_guest ? 'Create a free account to write about movies.' : 'Open any movie and tap “Write a post”.') : profile.privacy === 'private' ? 'Only they can read their posts.' : profile.privacy === 'friends' && f?.status !== 'accepted' ? 'Become friends to read their posts.' : undefined} />
          : posts.data.map((p) => <BlogPostCard key={p.id} post={p} mine={isMe} showMovie />)}
    </Screen>
  );
}
