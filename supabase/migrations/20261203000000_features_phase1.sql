-- CineLog Phase 1 features
--   1. Half-star ratings: watch_history.rating becomes numeric(2,1), 0.5–5 in 0.5 steps.
--      Existing integer ratings are kept as-is (4 → 4.0).
--   2. Blog posts about a movie (media_type ready for TV series in Phase 2).
--      Visibility follows the AUTHOR's profile privacy:
--        public → every signed-in user, friends → accepted friends, private → author only.
-- Safe to run on a database that already has data: nothing is deleted.

-- ═══════════════════════════ 1. Half-star ratings ═══════════════════════════
alter table public.watch_history drop constraint if exists watch_history_rating_check;
alter table public.watch_history
  alter column rating type numeric(2,1) using rating::numeric(2,1);
alter table public.watch_history add constraint watch_history_rating_check
  check (rating >= 0.5 and rating <= 5 and rating * 2 = floor(rating * 2));

-- RPCs that took p_rating smallint → numeric. Drop + recreate (signature change).
drop function if exists public.mark_as_watched(uuid, date, smallint, text);
drop function if exists public.log_watch(uuid, date, smallint, text);

create or replace function public.mark_as_watched(
  p_watchlist_id uuid, p_watched_on date default current_date,
  p_rating numeric default null, p_note text default null
) returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_w watchlist;
  v_m movies;
  v_id uuid;
begin
  if v_uid is null then raise exception 'not authenticated'; end if;
  select * into v_w from watchlist where id = p_watchlist_id and user_id = v_uid for update;
  if not found then raise exception 'watchlist entry not found'; end if;
  select * into v_m from movies where id = v_w.movie_id;

  insert into watch_history (user_id, movie_id, tmdb_id, title, poster_path, watched_on, rating, note, recommended_by)
  values (v_uid, v_m.id, v_m.tmdb_id, v_m.title, v_m.poster_path,
          coalesce(p_watched_on, current_date), p_rating, nullif(btrim(p_note), ''), v_w.recommended_by)
  returning id into v_id;

  delete from watchlist where id = v_w.id;
  return v_id;
end $$;

create or replace function public.log_watch(
  p_movie_id uuid, p_watched_on date default current_date,
  p_rating numeric default null, p_note text default null
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_m movies; v_id uuid;
begin
  if v_uid is null then raise exception 'not authenticated'; end if;
  select * into v_m from movies where id = p_movie_id;
  if not found then raise exception 'movie not found'; end if;
  insert into watch_history (user_id, movie_id, tmdb_id, title, poster_path, watched_on, rating, note)
  values (v_uid, v_m.id, v_m.tmdb_id, v_m.title, v_m.poster_path,
          coalesce(p_watched_on, current_date), p_rating, nullif(btrim(p_note), ''))
  returning id into v_id;
  delete from watchlist where user_id = v_uid and movie_id = p_movie_id;
  return v_id;
end $$;

revoke execute on function public.mark_as_watched(uuid, date, numeric, text) from public, anon;
revoke execute on function public.log_watch(uuid, date, numeric, text) from public, anon;
grant execute on function public.mark_as_watched(uuid, date, numeric, text) to authenticated;
grant execute on function public.log_watch(uuid, date, numeric, text) to authenticated;

-- ═══════════════════════════ 2. Blog posts ═══════════════════════════
-- Profile-level visibility (same privacy rule as can_view_activity, but blog posts are
-- not the diary, so the "share my diary" switch does not hide them).
create or replace function public.can_view_profile_content(owner uuid, viewer uuid default auth.uid())
returns boolean language sql stable security definer set search_path = public as $$
  select owner = viewer or exists (
    select 1 from profiles p
    where p.id = owner and not p.is_guest
      and (p.privacy = 'public' or (p.privacy = 'friends' and are_friends(owner, viewer)))
  );
$$;
revoke execute on function public.can_view_profile_content(uuid, uuid) from public, anon;
grant execute on function public.can_view_profile_content(uuid, uuid) to authenticated;

create table if not exists public.blog_posts (
  id            uuid primary key default gen_random_uuid(),
  author_id     uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  tmdb_id       integer not null check (tmdb_id > 0),
  media_type    text not null default 'movie' check (media_type in ('movie', 'tv')),
  title         text not null check (char_length(btrim(title)) between 1 and 300),
  poster_path   text check (poster_path is null or char_length(poster_path) <= 200),
  post_title    text not null check (char_length(btrim(post_title)) between 1 and 120),
  body          text not null check (char_length(btrim(body)) between 1 and 10000),
  has_spoilers  boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists blog_posts_media_idx  on public.blog_posts (media_type, tmdb_id, created_at desc);
create index if not exists blog_posts_author_idx on public.blog_posts (author_id, created_at desc);
drop trigger if exists blog_posts_touch on public.blog_posts;
create trigger blog_posts_touch before update on public.blog_posts
  for each row execute function public.touch_updated_at();

alter table public.blog_posts enable row level security;

drop policy if exists "blog posts visible per author privacy" on public.blog_posts;
create policy "blog posts visible per author privacy" on public.blog_posts
  for select to authenticated using (public.can_view_profile_content(author_id));
drop policy if exists "blog posts insert own (no guests)" on public.blog_posts;
create policy "blog posts insert own (no guests)" on public.blog_posts
  for insert to authenticated with check (author_id = auth.uid() and not public.is_guest());
drop policy if exists "blog posts update own" on public.blog_posts;
create policy "blog posts update own" on public.blog_posts
  for update to authenticated using (author_id = auth.uid()) with check (author_id = auth.uid());
drop policy if exists "blog posts delete own" on public.blog_posts;
create policy "blog posts delete own" on public.blog_posts
  for delete to authenticated using (author_id = auth.uid());

-- Column-level privileges: clients may only write the content columns.
revoke all on public.blog_posts from anon;
revoke insert, update on public.blog_posts from authenticated;
grant select, delete on public.blog_posts to authenticated;
grant insert (author_id, tmdb_id, media_type, title, poster_path, post_title, body, has_spoilers) on public.blog_posts to authenticated;
grant update (post_title, body, has_spoilers) on public.blog_posts to authenticated;

-- Tell PostgREST about the new signatures / table.
notify pgrst, 'reload schema';
