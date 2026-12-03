-- CineLog Phase 3: episode & season tracking, Continue Watching, friends' watchlists.
--
--   * episode_progress   one row per watched episode (user, show tmdb_id, season, episode). RPC-only writes.
--   * series_progress    one row per (user, show): counts, state (watching / caught_up / completed),
--                        last activity, and the diary entry the completion created (idempotency marker).
--   * set_episode_progress(...)  the single, atomic write path. Marks / unmarks a batch of episodes
--                        (one episode or a whole season) and then places the series:
--        - any episode marked            → series goes on the watchlist as 'currently_watching' (if it isn't there)
--        - all aired episodes watched and TMDB status Ended/Canceled
--                                         → ONE series-level diary entry (date = p_completed_on or today,
--                                           no rating) and the series leaves the watchlist   (state 'completed')
--        - all aired watched, show still Returning / In Production
--                                         → stays on the watchlist, state 'caught_up'
--        - unmarking after completion     → the diary entry is kept (it records that they finished it),
--                                           the series is NOT put back on the watchlist, and completing it
--                                           again does NOT create a second entry (completed_history_id is kept).
--                                           If the user deletes that diary entry, a later completion logs it again.
--   * Reads follow the same rule as the diary (can_view_activity: privacy + "share my diary" + friendship),
--     and guests are never visible to anyone but themselves.
--   * Friends' watchlists: the watchlist table was already readable through can_view_activity (same rule as
--     the diary), so no policy change is needed there; the apps now show it on profiles.
--
-- Additive only: no existing table, column, policy or RPC signature changes. Re-runnable.

-- ═══════════════════════════ 1. Visibility helper ═══════════════════════════
create or replace function public.can_view_progress(owner uuid, viewer uuid default auth.uid())
returns boolean language sql stable security definer set search_path = public as $$
  select owner = viewer or (
    public.can_view_activity(owner, viewer)
    and not exists (select 1 from profiles p where p.id = owner and p.is_guest)
  );
$$;
revoke execute on function public.can_view_progress(uuid, uuid) from public, anon;
grant execute on function public.can_view_progress(uuid, uuid) to authenticated;

-- ═══════════════════════════ 2. episode_progress ═══════════════════════════
create table if not exists public.episode_progress (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references public.profiles (id) on delete cascade,
  tmdb_id         integer not null check (tmdb_id > 0),
  season_number   integer not null check (season_number between 0 and 1000),
  episode_number  integer not null check (episode_number between 1 and 100000),
  watched_at      timestamptz not null default now(),
  unique (user_id, tmdb_id, season_number, episode_number)
);
create index if not exists episode_progress_user_show_idx on public.episode_progress (user_id, tmdb_id);
create index if not exists episode_progress_user_time_idx on public.episode_progress (user_id, watched_at desc);

alter table public.episode_progress enable row level security;
drop policy if exists "episode progress visible per privacy" on public.episode_progress;
create policy "episode progress visible per privacy" on public.episode_progress
  for select to authenticated using (public.can_view_progress(user_id));
revoke all on public.episode_progress from anon;
revoke insert, update, delete on public.episode_progress from authenticated;
grant select on public.episode_progress to authenticated;

-- ═══════════════════════════ 3. series_progress ═══════════════════════════
create table if not exists public.series_progress (
  user_id               uuid not null references public.profiles (id) on delete cascade,
  tmdb_id               integer not null check (tmdb_id > 0),
  movie_id              uuid not null references public.movies (id) on delete cascade,
  watched_count         integer not null default 0,      -- regular-season episodes marked (season > 0)
  aired_watched         integer not null default 0,      -- of those, how many have aired
  aired_total           integer,                         -- aired regular-season episodes (from TMDB, last reported)
  last_aired_season     integer,
  last_aired_episode    integer,
  show_status           text,                            -- TMDB wording: Returning Series, Ended, Canceled…
  state                 text not null default 'watching'
                        check (state in ('not_started', 'watching', 'caught_up', 'completed')),
  last_season           integer,                         -- most recently marked episode
  last_episode          integer,
  completed_history_id  uuid references public.watch_history (id) on delete set null,
  last_activity_at      timestamptz not null default now(),
  created_at            timestamptz not null default now(),
  primary key (user_id, tmdb_id)
);
create index if not exists series_progress_user_activity_idx on public.series_progress (user_id, last_activity_at desc);

alter table public.series_progress enable row level security;
drop policy if exists "series progress visible per privacy" on public.series_progress;
create policy "series progress visible per privacy" on public.series_progress
  for select to authenticated using (public.can_view_progress(user_id));
revoke all on public.series_progress from anon;
revoke insert, update, delete on public.series_progress from authenticated;
grant select on public.series_progress to authenticated;

-- ═══════════════════════════ 4. set_episode_progress ═══════════════════════════
-- p_episodes: [{"s": 1, "e": 3}, …] (may be empty: then it only re-evaluates the state with fresh TMDB
-- numbers, and does nothing at all when the user has no progress on that show).
-- p_aired_total / p_last_aired_*: aired regular-season episodes and the last aired one (from TMDB).
-- p_show_status: TMDB status. p_completed_on: the client's local date for the diary entry (default today).
create or replace function public.set_episode_progress(
  p_movie_id uuid,
  p_episodes jsonb,
  p_watched boolean default true,
  p_aired_total integer default null,
  p_last_aired_season integer default null,
  p_last_aired_episode integer default null,
  p_show_status text default null,
  p_completed_on date default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_m movies;
  v_sp series_progress;
  v_n int;
  v_cnt int; v_aired_w int;
  v_total int; v_ls int; v_le int; v_status text;
  v_complete boolean; v_ended boolean;
  v_state text;
  v_hist uuid; v_logged boolean := false;
  v_wl uuid;
  v_last_s int; v_last_e int;
begin
  if v_uid is null then raise exception 'not authenticated'; end if;
  select * into v_m from movies where id = p_movie_id;
  if not found or v_m.media_type <> 'tv' then raise exception 'series not found'; end if;
  if p_episodes is null or jsonb_typeof(p_episodes) <> 'array' then raise exception 'episodes must be a list'; end if;
  v_n := jsonb_array_length(p_episodes);
  if v_n > 5000 then raise exception 'too many episodes at once'; end if;
  if exists (select 1 from jsonb_array_elements(p_episodes) e
             where jsonb_typeof(e -> 's') <> 'number' or jsonb_typeof(e -> 'e') <> 'number'
                or (e ->> 's')::numeric not between 0 and 1000 or (e ->> 'e')::numeric not between 1 and 100000
                or (e ->> 's')::numeric <> floor((e ->> 's')::numeric) or (e ->> 'e')::numeric <> floor((e ->> 'e')::numeric)) then
    raise exception 'invalid episode';
  end if;
  if p_aired_total is not null and p_aired_total < 0 then raise exception 'invalid aired total'; end if;
  if p_completed_on is not null and p_completed_on > current_date + 1 then raise exception 'date in the future'; end if;

  -- Re-evaluate only: nothing to do for a show the user never tracked.
  if v_n = 0 and not exists (select 1 from series_progress where user_id = v_uid and tmdb_id = v_m.tmdb_id) then
    return jsonb_build_object('state', 'not_started', 'watched_count', 0, 'aired_watched', 0,
                              'aired_total', p_aired_total, 'logged', false, 'diary_id', null);
  end if;

  -- One progress row per (user, show); locking it serialises concurrent calls for the same show.
  insert into series_progress (user_id, tmdb_id, movie_id) values (v_uid, v_m.tmdb_id, v_m.id)
  on conflict (user_id, tmdb_id) do nothing;
  select * into v_sp from series_progress where user_id = v_uid and tmdb_id = v_m.tmdb_id for update;

  if v_n > 0 then
    if p_watched then
      insert into episode_progress (user_id, tmdb_id, season_number, episode_number)
      select distinct v_uid, v_m.tmdb_id, (e ->> 's')::int, (e ->> 'e')::int from jsonb_array_elements(p_episodes) e
      on conflict (user_id, tmdb_id, season_number, episode_number) do nothing;
    else
      delete from episode_progress ep
      using (select distinct (e ->> 's')::int s, (e ->> 'e')::int en from jsonb_array_elements(p_episodes) e) x
      where ep.user_id = v_uid and ep.tmdb_id = v_m.tmdb_id and ep.season_number = x.s and ep.episode_number = x.en;
    end if;
  end if;

  -- Fresh TMDB numbers win; otherwise keep the last ones reported.
  if p_aired_total is not null then
    v_total := p_aired_total; v_ls := p_last_aired_season; v_le := p_last_aired_episode;
  else
    v_total := v_sp.aired_total; v_ls := v_sp.last_aired_season; v_le := v_sp.last_aired_episode;
  end if;
  v_status := coalesce(nullif(btrim(p_show_status), ''), v_sp.show_status);

  -- Specials (season 0) never count toward completion.
  select count(*) filter (where season_number > 0),
         count(*) filter (where season_number > 0
                            and (v_ls is null or v_le is null or (season_number, episode_number) <= (v_ls, v_le)))
    into v_cnt, v_aired_w
  from episode_progress where user_id = v_uid and tmdb_id = v_m.tmdb_id;

  select season_number, episode_number into v_last_s, v_last_e from episode_progress
  where user_id = v_uid and tmdb_id = v_m.tmdb_id
  order by watched_at desc, season_number desc, episode_number desc limit 1;

  v_complete := coalesce(v_total, 0) > 0 and v_aired_w >= v_total;
  v_ended := v_status in ('Ended', 'Canceled', 'Cancelled');
  v_hist := v_sp.completed_history_id;

  if v_complete and v_ended then
    v_state := 'completed';
    if v_hist is null or not exists (select 1 from watch_history where id = v_hist and user_id = v_uid) then
      insert into watch_history (user_id, movie_id, tmdb_id, title, poster_path, watched_on, rating, note, recommended_by)
      values (v_uid, v_m.id, v_m.tmdb_id, v_m.title, v_m.poster_path, coalesce(p_completed_on, current_date), null, null,
              (select recommended_by from watchlist where user_id = v_uid and movie_id = v_m.id))
      returning id into v_hist;
      v_logged := true;
    end if;
    delete from watchlist where user_id = v_uid and movie_id = v_m.id;
  else
    v_state := case when v_complete then 'caught_up' when v_cnt > 0 then 'watching' else 'not_started' end;
    -- Marking episodes puts the series on the watchlist (never on unmark / re-evaluate).
    if p_watched and v_n > 0 and v_cnt > 0 then
      insert into watchlist (user_id, movie_id, status) values (v_uid, v_m.id, 'currently_watching')
      on conflict (user_id, movie_id) do update set status = 'currently_watching'
        where watchlist.status <> 'currently_watching';
    end if;
  end if;

  select id into v_wl from watchlist where user_id = v_uid and movie_id = v_m.id;

  update series_progress set
    movie_id = v_m.id,
    watched_count = v_cnt, aired_watched = v_aired_w, aired_total = v_total,
    last_aired_season = v_ls, last_aired_episode = v_le, show_status = v_status,
    state = v_state, last_season = v_last_s, last_episode = v_last_e,
    completed_history_id = v_hist,
    last_activity_at = case when v_n > 0 then now() else last_activity_at end
  where user_id = v_uid and tmdb_id = v_m.tmdb_id;

  return jsonb_build_object('state', v_state, 'watched_count', v_cnt, 'aired_watched', v_aired_w, 'aired_total', v_total,
                            'logged', v_logged, 'diary_id', v_hist, 'watchlist_id', v_wl);
end $$;
revoke execute on function public.set_episode_progress(uuid, jsonb, boolean, integer, integer, integer, text, date) from public, anon;
grant execute on function public.set_episode_progress(uuid, jsonb, boolean, integer, integer, integer, text, date) to authenticated;

-- Realtime is not needed for these tables (the apps refetch on focus).
notify pgrst, 'reload schema';
