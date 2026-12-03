-- CineLog: the "watched on" date of a diary entry becomes OPTIONAL.
--
--   * watch_history.watched_on is nullable (NULL = "No date"). Existing rows are not touched.
--     The column default (current_date) and the no-future-date check stay; NULL passes the check.
--   * mark_as_watched / log_watch keep their exact signatures (so PostgREST + older apps keep working):
--       - param omitted          → its default current_date → dated today (old APK behaviour)
--       - param passed as NULL   → stored as NULL (undated)   ← new clients send this for "No date"
--     Previously a NULL was coalesced to today.
--   * Diary ordering index now matches the client order: watched_on desc NULLS LAST, then created_at desc.
--
-- Re-runnable: every statement is idempotent.

-- ═══════════════════════════ 1. Column ═══════════════════════════
alter table public.watch_history alter column watched_on drop not null;

-- The future-date check from init (unnamed → watch_history_watched_on_check). Recreate it with a stable
-- name so it is guaranteed present; a NULL date satisfies it (CHECK passes on NULL).
alter table public.watch_history drop constraint if exists watch_history_watched_on_check;
alter table public.watch_history add constraint watch_history_watched_on_check
  check (watched_on <= current_date + 1);

-- ═══════════════════════════ 2. Diary ordering index ═══════════════════════════
-- Old: (user_id, watched_on desc) — DESC defaults to NULLS FIRST, which would not serve
-- "order by watched_on desc nulls last, created_at desc".
drop index if exists public.history_user_date_idx;
create index if not exists history_user_date_idx
  on public.watch_history (user_id, watched_on desc nulls last, created_at desc);

-- ═══════════════════════════ 3. RPCs (same signatures, NULL now means "no date") ═══════════════════════════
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
          p_watched_on, p_rating, nullif(btrim(p_note), ''), v_w.recommended_by)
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
          p_watched_on, p_rating, nullif(btrim(p_note), ''))
  returning id into v_id;
  -- watching it also clears it from the active watchlist
  delete from watchlist where user_id = v_uid and movie_id = p_movie_id;
  return v_id;
end $$;

revoke execute on function public.mark_as_watched(uuid, date, numeric, text) from public, anon;
revoke execute on function public.log_watch(uuid, date, numeric, text) from public, anon;
grant execute on function public.mark_as_watched(uuid, date, numeric, text) to authenticated;
grant execute on function public.log_watch(uuid, date, numeric, text) to authenticated;
