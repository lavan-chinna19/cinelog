-- CineLog Phase 2: TV series (web series, sitcoms, TV shows)
--
-- TMDB movie ids and TV ids are separate number spaces that collide (e.g. 1399 is both a
-- movie and Game of Thrones), so a title's identity becomes (tmdb_id, media_type).
--
--   * movies (the TMDB cache) gets media_type + series counts; unique key (tmdb_id) → (tmdb_id, media_type).
--   * watchlist, watch_history and movie_recommendations get a denormalised media_type that a
--     trigger always copies from the cached title (clients can't write it). Their own
--     uniqueness already runs through movies.id, so a movie and a series with the same TMDB id
--     never clash: watchlist stays unique (user_id, movie_id).
--   * upsert_movie takes p_media_type (default 'movie') + season/episode counts. The old 8-argument
--     call still resolves to it, so older apps (and the already-installed APK) keep working.
--     add_to_watchlist / mark_as_watched / log_watch / send_recommendation keep their signatures:
--     they work on the internal title uuid, which already says whether it's a movie or a series.
--
-- Safe on a live database: nothing is deleted, every existing row is backfilled as 'movie'.

-- ═══════════════════════════ 1. Title cache ═══════════════════════════
alter table public.movies add column if not exists media_type text not null default 'movie';
alter table public.movies drop constraint if exists movies_media_type_check;
alter table public.movies add constraint movies_media_type_check check (media_type in ('movie', 'tv'));
alter table public.movies add column if not exists number_of_seasons integer check (number_of_seasons is null or number_of_seasons >= 0);
alter table public.movies add column if not exists number_of_episodes integer check (number_of_episodes is null or number_of_episodes >= 0);

-- drop every UNIQUE constraint that covers tmdb_id alone (named movies_tmdb_id_key by default)
do $$
declare c record;
begin
  for c in
    select con.conname from pg_constraint con
    where con.conrelid = 'public.movies'::regclass and con.contype = 'u'
      and con.conkey = array[(select attnum from pg_attribute where attrelid = 'public.movies'::regclass and attname = 'tmdb_id')]
  loop
    execute format('alter table public.movies drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.movies drop constraint if exists movies_tmdb_media_key;
alter table public.movies add constraint movies_tmdb_media_key unique (tmdb_id, media_type);

-- ═══════════════════════════ 2. media_type on user tables ═══════════════════════════
alter table public.watchlist             add column if not exists media_type text not null default 'movie';
alter table public.watch_history         add column if not exists media_type text not null default 'movie';
alter table public.movie_recommendations add column if not exists media_type text not null default 'movie';
alter table public.watchlist             drop constraint if exists watchlist_media_type_check;
alter table public.watch_history         drop constraint if exists watch_history_media_type_check;
alter table public.movie_recommendations drop constraint if exists movie_recommendations_media_type_check;
alter table public.watchlist             add constraint watchlist_media_type_check             check (media_type in ('movie', 'tv'));
alter table public.watch_history         add constraint watch_history_media_type_check         check (media_type in ('movie', 'tv'));
alter table public.movie_recommendations add constraint movie_recommendations_media_type_check check (media_type in ('movie', 'tv'));

-- Backfill from the cache (every existing title is a movie, so this is a no-op today; it keeps
-- the migration correct if it is ever re-run after series exist).
update public.watchlist w set media_type = m.media_type from public.movies m where m.id = w.movie_id and w.media_type <> m.media_type;
update public.watch_history h set media_type = m.media_type from public.movies m where m.id = h.movie_id and h.media_type <> m.media_type;
update public.movie_recommendations r set media_type = m.media_type from public.movies m where m.id = r.movie_id and r.media_type <> m.media_type;

-- The denormalised column always mirrors the cached title.
create or replace function public.sync_title_media_type()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.media_type := coalesce((select media_type from movies where id = new.movie_id), 'movie');
  return new;
end $$;
revoke execute on function public.sync_title_media_type() from public, anon, authenticated;

drop trigger if exists watchlist_media_type on public.watchlist;
create trigger watchlist_media_type before insert or update of movie_id, media_type on public.watchlist
  for each row execute function public.sync_title_media_type();
drop trigger if exists history_media_type on public.watch_history;
create trigger history_media_type before insert or update of movie_id, media_type on public.watch_history
  for each row execute function public.sync_title_media_type();
drop trigger if exists recs_media_type on public.movie_recommendations;
create trigger recs_media_type before insert or update of movie_id, media_type on public.movie_recommendations
  for each row execute function public.sync_title_media_type();

create index if not exists history_user_media_tmdb_idx on public.watch_history (user_id, media_type, tmdb_id);

-- ═══════════════════════════ 3. upsert_movie(…, p_media_type) ═══════════════════════════
drop function if exists public.upsert_movie(int, text, date, text, text, text, text[], int);
create or replace function public.upsert_movie(
  p_tmdb_id int, p_title text, p_release_date date default null,
  p_poster_path text default null, p_backdrop_path text default null,
  p_overview text default null, p_genres text[] default '{}', p_runtime int default null,
  p_media_type text default 'movie', p_number_of_seasons int default null, p_number_of_episodes int default null
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_type text := coalesce(nullif(btrim(p_media_type), ''), 'movie');
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  if p_tmdb_id is null or p_tmdb_id <= 0 or coalesce(btrim(p_title), '') = '' then
    raise exception 'invalid movie';
  end if;
  if v_type not in ('movie', 'tv') then raise exception 'invalid media type'; end if;
  insert into movies (tmdb_id, media_type, title, release_date, poster_path, backdrop_path, overview, genres, runtime,
                      number_of_seasons, number_of_episodes)
  values (p_tmdb_id, v_type, left(p_title, 300), p_release_date, p_poster_path, p_backdrop_path,
          left(p_overview, 4000), coalesce(p_genres, '{}'), p_runtime,
          case when v_type = 'tv' then p_number_of_seasons end, case when v_type = 'tv' then p_number_of_episodes end)
  on conflict (tmdb_id, media_type) do update set
    title              = excluded.title,
    release_date       = coalesce(excluded.release_date, movies.release_date),
    poster_path        = coalesce(excluded.poster_path, movies.poster_path),
    backdrop_path      = coalesce(excluded.backdrop_path, movies.backdrop_path),
    overview           = coalesce(excluded.overview, movies.overview),
    genres             = case when cardinality(excluded.genres) > 0 then excluded.genres else movies.genres end,
    runtime            = coalesce(excluded.runtime, movies.runtime),
    number_of_seasons  = coalesce(excluded.number_of_seasons, movies.number_of_seasons),
    number_of_episodes = coalesce(excluded.number_of_episodes, movies.number_of_episodes)
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function public.upsert_movie(int, text, date, text, text, text, text[], int, text, int, int) from public, anon;
grant execute on function public.upsert_movie(int, text, date, text, text, text, text[], int, text, int, int) to authenticated;

-- ═══════════════════════════ 4. Recommendations carry the media type ═══════════════════════════
-- Same signatures as before (grants are kept); notification data now includes tmdb_id + media_type
-- so clients can link to /movie/… or /tv/….
create or replace function public.add_to_watchlist(
  p_movie_id uuid,
  p_status public.watchlist_status default 'want_to_watch',
  p_recommendation_id uuid default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_rec movie_recommendations;
  v_existing uuid;
  v_new uuid;
begin
  if v_uid is null then raise exception 'not authenticated'; end if;

  if p_recommendation_id is not null then
    select * into v_rec from movie_recommendations where id = p_recommendation_id;
    if not found or v_rec.recipient_id <> v_uid then raise exception 'recommendation not found'; end if;
    p_movie_id := v_rec.movie_id;
  end if;
  if not exists (select 1 from movies where id = p_movie_id) then raise exception 'movie not found'; end if;

  select id into v_existing from watchlist where user_id = v_uid and movie_id = p_movie_id;
  if v_existing is not null then
    return jsonb_build_object('status', 'exists', 'watchlist_id', v_existing);
  end if;

  insert into watchlist (user_id, movie_id, status, recommended_by, recommendation_id)
  values (v_uid, p_movie_id, p_status, v_rec.sender_id, v_rec.id)
  returning id into v_new;

  if v_rec.id is not null then
    update movie_recommendations set watchlist_id = v_new, accepted_at = now() where id = v_rec.id;
    perform notify(v_rec.sender_id, v_uid, 'recommendation_added', v_rec.id,
      (select jsonb_build_object('movie_id', m.id, 'title', m.title, 'tmdb_id', m.tmdb_id, 'media_type', m.media_type)
         from movies m where m.id = v_rec.movie_id));
  end if;

  return jsonb_build_object('status', 'added', 'watchlist_id', v_new);
end $$;

create or replace function public.send_recommendation(
  p_conversation_id uuid, p_movie_id uuid, p_message text default null
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_other uuid; v_rec uuid; v_msg uuid;
begin
  if public.is_guest() then raise exception 'Create a free account to add friends and chat.'; end if;
  if not is_conversation_member(p_conversation_id, v_uid) then raise exception 'not a member'; end if;
  select user_id into v_other from conversation_members
  where conversation_id = p_conversation_id and user_id <> v_uid limit 1;
  if v_other is null then raise exception 'no recipient'; end if;
  if not exists (select 1 from movies where id = p_movie_id) then raise exception 'movie not found'; end if;

  insert into movie_recommendations (sender_id, recipient_id, movie_id, conversation_id, message)
  values (v_uid, v_other, p_movie_id, p_conversation_id, nullif(btrim(left(p_message, 500)), ''))
  returning id into v_rec;

  insert into messages (conversation_id, sender_id, kind, body, recommendation_id)
  values (p_conversation_id, v_uid, 'recommendation', nullif(btrim(left(p_message, 500)), ''), v_rec)
  returning id into v_msg;

  perform notify(v_other, v_uid, 'recommendation', v_rec,
    (select jsonb_build_object('movie_id', m.id, 'conversation_id', p_conversation_id, 'title', m.title,
                               'tmdb_id', m.tmdb_id, 'media_type', m.media_type)
       from movies m where m.id = p_movie_id));
  return v_msg;
end $$;

-- ═══════════════════════════ 5. Profile summary: movies vs series ═══════════════════════════
create or replace function public.get_profile_summary(p_user_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_can boolean := can_view_activity(p_user_id, auth.uid()); v_out jsonb;
begin
  select jsonb_build_object(
    'can_view_activity', v_can,
    'friends_count', (select count(*) from friendships where status = 'accepted'
                       and p_user_id in (requester_id, addressee_id)),
    'watched_count', case when v_can then (select count(*) from watch_history where user_id = p_user_id) end,
    'watched_movies_count', case when v_can then (select count(*) from watch_history where user_id = p_user_id and media_type = 'movie') end,
    'watched_series_count', case when v_can then (select count(*) from watch_history where user_id = p_user_id and media_type = 'tv') end,
    'watchlist_count', case when v_can then (select count(*) from watchlist where user_id = p_user_id) end,
    'favourite_genres', case when v_can then (
       select coalesce(jsonb_agg(g order by n desc), '[]'::jsonb) from (
         select genre as g, count(*) as n
         from watch_history h join movies m on m.id = h.movie_id, unnest(m.genres) genre
         where h.user_id = p_user_id group by genre order by n desc limit 3) t) end,
    'friendship', (select jsonb_build_object('id', f.id, 'status', f.status,
                     'direction', case when f.requester_id = auth.uid() then 'outgoing' else 'incoming' end)
                   from friendships f
                   where least(requester_id, addressee_id) = least(auth.uid(), p_user_id)
                     and greatest(requester_id, addressee_id) = greatest(auth.uid(), p_user_id))
  ) into v_out;
  return v_out;
end $$;

-- Column privileges are unchanged: media_type is never client-writable (watchlist: update(status) only;
-- watch_history: update(watched_on, rating, note) only; movies + movie_recommendations: RPC only).

notify pgrst, 'reload schema';
