'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Check, Globe, Lock, MessageCircle, Pencil, PenLine, UserCheck, UserMinus, UserPlus, Users } from 'lucide-react';
import { episodeLabel, formatDate, type Profile, type SeriesProgress } from '@cinelog/shared';
import { getApi } from '@/lib/api';
import { useAsync } from '@/lib/useAsync';
import { MovieCard, PosterGrid, movieHref } from './movies/MovieCard';
import { ProgressBar } from './movies/EpisodeTracker';
import { BlogPostCard } from './blog/BlogPosts';
import { Avatar, Badge, Button, EmptyState, PosterGridSkeleton, Skeleton, Tabs, useToast } from './ui';

const PRIVACY = { public: { icon: Globe, label: 'Public' }, friends: { icon: Users, label: 'Friends only' }, private: { icon: Lock, label: 'Private' } };

export function ProfileView({ profile, isMe }: { profile: Profile; isMe: boolean }) {
  const api = getApi();
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const summary = useAsync(() => api.profiles.summary(profile.id), [profile.id]);
  const [tab, setTab] = useState<'diary' | 'watchlist'>('diary');
  // Watchlist + episode progress use the same visibility rule as the diary (RLS: can_view_activity).
  const wl = useAsync(async () => {
    if (tab !== 'watchlist' || !(summary.data?.can_view_activity || isMe)) return null;
    const [items, progress] = await Promise.all([api.watchlist.list({ userId: profile.id }), api.episodes.progressFor(profile.id).catch(() => [] as SeriesProgress[])]);
    return { items, progress: new Map(progress.map((p) => [p.tmdb_id, p])) };
  }, [profile.id, tab, summary.data?.can_view_activity]);
  const recent = useAsync(async () => (summary.data?.can_view_activity || isMe ? (await api.diary.page({ userId: profile.id, pageSize: 12 })).items : []), [profile.id, summary.data?.can_view_activity]);
  // RLS returns only the posts this viewer may read (author's privacy: public / friends / private).
  const posts = useAsync(() => api.blogs.byAuthor(profile.id), [profile.id, summary.data?.friendship?.status]);
  const s = summary.data;
  const P = PRIVACY[profile.privacy];

  async function act(fn: () => Promise<unknown>, msg: string) {
    setBusy(true); try { await fn(); toast(msg); await summary.reload(true); } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  }

  const f = s?.friendship;
  return (
    <div className="space-y-8">
      <section className="relative overflow-hidden rounded-3xl border border-line bg-surface/60 p-6 sm:p-8">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(60%_80%_at_0%_0%,rgba(240,163,94,.15),transparent),radial-gradient(50%_80%_at_100%_100%,rgba(167,139,250,.15),transparent)]" />
        <div className="relative flex flex-col gap-6 sm:flex-row sm:items-center">
          <Avatar url={profile.avatar_url} name={profile.username} size={104} />
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-heading text-2xl font-bold sm:text-3xl">@{profile.username}</h1>
              <Badge><P.icon className="h-3 w-3" /> {P.label}</Badge>
            </div>
            {profile.display_name && <p className="font-accent text-lg italic text-ink-muted">{profile.display_name}</p>}
            <p className="max-w-xl text-sm text-ink">{profile.bio || <span className="text-ink-muted">{isMe ? 'Add a bio in settings.' : 'No bio yet.'}</span>}</p>
            {s?.favourite_genres?.length ? <div className="flex flex-wrap gap-1.5 pt-1">{s.favourite_genres.map((g) => <Badge key={g} tone="lavender">{g}</Badge>)}</div> : null}
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            {isMe ? <Link href="/settings"><Button variant="secondary"><Pencil className="h-4 w-4" /> Edit profile</Button></Link>
              : !s ? <Skeleton className="h-10 w-32" />
              : f?.status === 'accepted' ? <>
                  <Button onClick={async () => router.push(`/messages/${await api.messages.open(profile.id)}`)}><MessageCircle className="h-4 w-4" /> Message</Button>
                  <Button variant="ghost" loading={busy} onClick={() => confirm('Remove friend?') && act(() => api.friends.remove(f.id), 'Friend removed')}><UserMinus className="h-4 w-4" /></Button>
                </>
              : f?.direction === 'incoming' ? <Button loading={busy} onClick={() => act(() => api.friends.respond(f.id, true), 'Friend request accepted')}><Check className="h-4 w-4" /> Accept request</Button>
              : f?.direction === 'outgoing' ? <Button variant="secondary" loading={busy} onClick={() => act(() => api.friends.remove(f.id), 'Request cancelled')}><UserCheck className="h-4 w-4" /> Requested · Cancel</Button>
              : <Button loading={busy} onClick={() => act(() => api.friends.request(profile.id), 'Friend request sent')}><UserPlus className="h-4 w-4" /> Add friend</Button>}
          </div>
        </div>
        <div className="relative mt-6 grid grid-cols-3 gap-3 border-t border-line/70 pt-5 text-center">
          {[['Watched', s?.watched_count], ['Watchlist', s?.watchlist_count], ['Friends', s?.friends_count]].map(([label, v]) => (
            <div key={label as string}><p className="font-heading text-2xl font-bold">{v ?? (s ? '—' : '…')}</p><p className="text-xs text-ink-muted">{label}</p></div>
          ))}
        </div>
      </section>

      <section>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-heading text-lg font-semibold">{tab === 'watchlist' ? 'Watchlist' : isMe ? 'Recently watched' : 'Diary'}</h2>
          <Tabs<'diary' | 'watchlist'> value={tab} onChange={setTab} tabs={[{ id: 'diary', label: 'Diary' }, { id: 'watchlist', label: 'Watchlist' }]} />
        </div>
        {summary.loading || (tab === 'diary' ? recent.loading : wl.loading) ? <PosterGridSkeleton count={6} />
          : !s?.can_view_activity && !isMe ? <EmptyState icon={<Lock className="h-7 w-7" />} title={tab === 'watchlist' ? 'This watchlist is private' : 'This diary is private'} body={profile.privacy === 'friends' ? 'Become friends to see what they watch.' : 'Only they can see their movies.'} />
          : tab === 'diary'
            ? (!recent.data?.length ? <EmptyState title="No movies logged yet" />
              : <PosterGrid>{recent.data.map((e) => <MovieCard key={e.id} title={e.title} poster={e.poster_path} date={formatDate(e.watched_on)} rating={e.rating} href={movieHref(e.tmdb_id, e.media_type)} mediaType={e.media_type} />)}</PosterGrid>)
            : wl.error ? <p className="text-sm text-notify">{wl.error}</p>
            : !wl.data?.items.length ? <EmptyState title="Nothing on the watchlist yet" />
            : <PosterGrid>{wl.data.items.map((e) => {
                const isTv = e.movie.media_type === 'tv';
                const p = isTv ? wl.data!.progress.get(e.movie.tmdb_id) : undefined;
                const footer = isTv && p && p.watched_count > 0
                  ? <div className="space-y-1 pt-1">
                      <ProgressBar value={p.aired_watched} max={p.aired_total ?? 0} />
                      <p className="text-[11px] text-ink-muted">{p.state === 'caught_up' ? 'Caught up' : p.aired_total ? `${p.aired_watched}/${p.aired_total} episodes` : `${p.watched_count} episodes`}{p.last_season != null && p.last_episode != null && p.state !== 'caught_up' ? ` · last ${episodeLabel(p.last_season, p.last_episode)}` : ''}</p>
                    </div>
                  : <p className="text-[11px] text-ink-muted">{isTv ? 'Series' : 'Movie'}{e.status === 'currently_watching' ? ' · Watching' : ''}</p>;
                return <MovieCard key={e.id} title={e.movie.title} poster={e.movie.poster_path} date={e.movie.release_date} href={movieHref(e.movie.tmdb_id, e.movie.media_type)} mediaType={e.movie.media_type}
                  badge={e.status === 'currently_watching' ? <Badge tone="amber" className="backdrop-blur">Watching</Badge> : undefined} footer={footer} />;
              })}</PosterGrid>}
      </section>

      <section>
        <h2 className="mb-4 font-heading text-lg font-semibold">Posts</h2>
        {posts.loading ? <PosterGridSkeleton count={2} />
          : posts.error ? <p className="text-sm text-notify">{posts.error}</p>
          : !posts.data?.length
            ? (isMe
                ? <EmptyState icon={<PenLine className="h-7 w-7" />} title="No posts yet" body={profile.is_guest ? 'Create a free account to write about movies.' : 'Open any movie and tap “Write a post”. Who can read them follows your privacy setting.'} />
                : <EmptyState icon={profile.privacy === 'public' ? <PenLine className="h-7 w-7" /> : <Lock className="h-7 w-7" />}
                    title={profile.privacy === 'public' || f?.status === 'accepted' && profile.privacy === 'friends' ? 'No posts yet' : 'Posts are hidden'}
                    body={profile.privacy === 'private' ? 'Only they can read their posts.' : profile.privacy === 'friends' && f?.status !== 'accepted' ? 'Become friends to read their posts.' : undefined} />)
            : <div className="grid gap-3 md:grid-cols-2">{posts.data.map((p) => <BlogPostCard key={p.id} post={p} mine={isMe} showMovie />)}</div>}
      </section>
    </div>
  );
}
