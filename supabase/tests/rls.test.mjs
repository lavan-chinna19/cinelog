// End-to-end database test for the CineLog migration.
// Runs real Postgres (PGlite, WASM) with minimal stubs of Supabase's auth/storage
// schemas, then walks the core user journey as two different signed-in users,
// checking RLS and RPC behaviour along the way.
//
//   cd supabase/tests && npm i @electric-sql/pglite && node rls.test.mjs
// Applies every migration in supabase/migrations in order (override the folder with MIG_DIR,
// or a single file with MIG for the old behaviour).
import { PGlite } from '@electric-sql/pglite';
import { citext } from '@electric-sql/pglite/contrib/citext';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const db = new PGlite({ extensions: { citext, pg_trgm } });

const STUBS = `
create role anon nologin; create role authenticated nologin;
create schema auth; create schema storage; create schema extensions;
create table auth.users (id uuid primary key, email text unique, raw_user_meta_data jsonb default '{}'::jsonb, is_anonymous boolean not null default false);
create function auth.jwt() returns jsonb language sql stable as
  $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
grant execute on function auth.jwt() to anon, authenticated;
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql as $$ select string_to_array(name, '/') $$;
create publication supabase_realtime;
grant usage on schema public, auth, storage to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
grant all on storage.objects to anon, authenticated;
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant all on sequences to anon, authenticated;
alter default privileges in schema public grant execute on functions to anon, authenticated;
`;

const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const C = '33333333-3333-3333-3333-333333333333';

const GUESTS = new Set();
async function as(uid, sql, params = []) {
  const claims = JSON.stringify(uid ? { sub: uid, is_anonymous: GUESTS.has(uid) } : {});
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false); select set_config('request.jwt.claims', '${claims}', false); set role ${uid ? 'authenticated' : 'anon'};`);
  try { return await db.query(sql, params); } finally { await db.exec('reset role;'); }
}
async function fails(uid, sql, params, label) {
  let threw = false;
  try { await as(uid, sql, params); } catch { threw = true; }
  assert.ok(threw, `expected failure: ${label}`);
  console.log('  ✓ blocked:', label);
}
const ok = (label) => console.log('  ✓', label);

await db.exec(STUBS);
const migDir = process.env.MIG_DIR ?? fileURLToPath(new URL('../migrations/', import.meta.url));
const migFiles = process.env.MIG ? [process.env.MIG] : readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort().map((f) => join(migDir, f));
for (const f of migFiles) await db.exec(readFileSync(f, 'utf8'));
ok(`migrations applied (${migFiles.length})`);

// sign-ups (trigger creates profiles)
await db.query(`insert into auth.users (id, email, raw_user_meta_data) values
  ($1,'ana@x.io','{"username":"ana"}'), ($2,'ben@x.io','{"username":"ben"}'), ($3,'cal@x.io','{"username":"cal"}')`, [A, B, C]);
const profs = await db.query('select username from profiles order by username');
assert.deepEqual(profs.rows.map(r => r.username), ['ana', 'ben', 'cal']); ok('profiles created by trigger');
assert.equal((await as(null, `select username_available('ana') v`)).rows[0].v, false);
assert.equal((await as(null, `select username_available('newbie') v`)).rows[0].v, true); ok('username availability');
await fails(null, 'select * from profiles', [], 'anon cannot read profiles');

// movies + watchlist
const mid = (await as(A, `select upsert_movie(27205,'Inception','2010-07-15','/p.jpg','/b.jpg','Dreams',array['Action','Science Fiction'],148) id`)).rows[0].id;
const mid2 = (await as(A, `select upsert_movie(157336,'Interstellar','2014-11-05','/i.jpg',null,'Space',array['Science Fiction','Drama'],169) id`)).rows[0].id;
await fails(A, `insert into movies (tmdb_id,title) values (1,'x')`, [], 'direct movie insert');
const add1 = (await as(A, `select add_to_watchlist($1) r`, [mid])).rows[0].r;
assert.equal(add1.status, 'added');
const add2 = (await as(A, `select add_to_watchlist($1) r`, [mid])).rows[0].r;
assert.equal(add2.status, 'exists'); ok('duplicate watchlist prevented');
await fails(A, `insert into watchlist (user_id,movie_id) values ($1,$2)`, [A, mid2], 'direct watchlist insert (RPC only)');
await as(A, `update watchlist set status='currently_watching' where id=$1`, [add1.watchlist_id]); ok('status update');
await fails(A, `update watchlist set recommended_by=$1 where id=$2`, [B, add1.watchlist_id], 'forging recommended_by');

// mark as watched → diary
// (date param omitted → its default current_date, exactly what older app builds do)
const hid = (await as(A, `select mark_as_watched(p_watchlist_id => $1, p_rating => 5, p_note => 'Mind-bending') id`, [add1.watchlist_id])).rows[0].id;
assert.equal((await as(A, 'select count(*)::int n from watchlist')).rows[0].n, 0);
const h = (await as(A, 'select *, watched_on = current_date as is_today from watch_history where id=$1', [hid])).rows[0];
assert.equal(h.title, 'Inception'); assert.equal(Number(h.rating), 5); assert.equal(h.is_today, true); ok('mark as watched moves to diary dated today (param omitted)');
await as(A, `update watch_history set watched_on='2026-10-01', note='edited' where id=$1`, [hid]); ok('diary date/note editable');
await as(A, `select log_watch($1, '2026-10-20', 4.5, 'Rewatch')`, [mid]);
assert.equal((await as(A, 'select count(*)::int n from watch_history where movie_id=$1', [mid])).rows[0].n, 2); ok('rewatches stored separately');
await fails(B, `update watch_history set note='hack' where id=$1 returning id`, [hid], 'other user editing diary')
  .catch(async () => { // RLS update on invisible rows affects 0 rows rather than erroring
    const r = await as(B, `update watch_history set note='hack' where id=$1 returning id`, [hid]);
    assert.equal(r.rows.length, 0); console.log('  ✓ blocked: other user editing diary (0 rows)');
  });

// privacy: default 'friends' → B (not friend) sees nothing
assert.equal((await as(B, 'select count(*)::int n from watch_history')).rows[0].n, 0); ok('non-friend cannot see friends-only diary');

// friends
await fails(B, `select get_or_create_conversation($1)`, [A], 'messaging a non-friend');
const fr = (await as(A, `select send_friend_request($1) r`, [B])).rows[0].r; assert.equal(fr.status, 'sent');
assert.equal((await as(A, `select send_friend_request($1) r`, [B])).rows[0].r.status, 'already_sent');
assert.equal((await as(B, `select count(*)::int n from notifications where type='friend_request'`)).rows[0].n, 1); ok('friend request + notification');
assert.equal((await as(C, 'select count(*)::int n from friendships')).rows[0].n, 0); ok('third party cannot see friendship');
await fails(A, `select respond_friend_request($1, true)`, [fr.id], 'requester accepting own request');
await as(B, `select respond_friend_request($1, true)`, [fr.id]);
assert.equal((await as(A, `select count(*)::int n from notifications where type='friend_accepted'`)).rows[0].n, 1); ok('accept + notification');
assert.equal((await as(B, 'select count(*)::int n from watch_history')).rows[0].n, 2); ok('friend can now see diary');
await as(A, `update profiles set privacy='private' where id=$1`, [A]);
assert.equal((await as(B, 'select count(*)::int n from watch_history')).rows[0].n, 0); ok('private profile hides diary from friends');
await as(A, `update profiles set privacy='friends' where id=$1`, [A]);
const summary = (await as(C, `select get_profile_summary($1) s`, [A])).rows[0].s;
assert.equal(summary.watched_count, null); assert.equal(summary.friends_count, 1); ok('profile summary respects privacy');
await fails(A, `update profiles set bio='x' where id=$1 returning id`, [B], 'editing someone else profile').catch(async () => {
  const r = await as(A, `update profiles set bio='x' where id=$1 returning id`, [B]); assert.equal(r.rows.length, 0);
  console.log('  ✓ blocked: editing someone else profile (0 rows)');
});

// messaging
const conv = (await as(A, `select get_or_create_conversation($1) id`, [B])).rows[0].id;
assert.equal((await as(B, `select get_or_create_conversation($1) id`, [A])).rows[0].id, conv); ok('one conversation per pair');
await as(A, `insert into messages (conversation_id, sender_id, body) values ($1,$2,'Hey 🎬')`, [conv, A]);
await fails(A, `insert into messages (conversation_id, sender_id, body) values ($1,$2,'spoof')`, [conv, B], 'sending as someone else');
await fails(C, `insert into messages (conversation_id, sender_id, body) values ($1,$2,'intrude')`, [conv, C], 'non-member sending');
assert.equal((await as(C, 'select count(*)::int n from messages')).rows[0].n, 0); ok('non-member cannot read messages');
const convB = (await as(B, 'select * from get_conversations()')).rows[0];
assert.equal(Number(convB.unread_count), 1); assert.equal(convB.last_message_body, 'Hey 🎬'); ok('conversation list + unread count');
await as(B, `select mark_conversation_read($1)`, [conv]);
assert.equal(Number((await as(B, 'select * from get_conversations()')).rows[0].unread_count), 0); ok('read receipts / mark read');

// recommendation → add to watchlist
const msgId = (await as(B, `select send_recommendation($1,$2,'You will love this') id`, [conv, mid2])).rows[0].id;
const recMsg = (await as(A, 'select * from messages where id=$1', [msgId])).rows[0];
assert.equal(recMsg.kind, 'recommendation');
const rec = (await as(A, 'select * from movie_recommendations where id=$1', [recMsg.recommendation_id])).rows[0];
await fails(C, `select add_to_watchlist(null, 'want_to_watch', $1)`, [rec.id], 'stranger redeeming recommendation');
const radd = (await as(A, `select add_to_watchlist(null, 'want_to_watch', $1) r`, [rec.id])).rows[0].r;
assert.equal(radd.status, 'added');
const w = (await as(A, 'select * from watchlist where id=$1', [radd.watchlist_id])).rows[0];
assert.equal(w.recommended_by, B); assert.equal(w.recommendation_id, rec.id);
assert.equal((await as(A, `select add_to_watchlist(null, 'want_to_watch', $1) r`, [rec.id])).rows[0].r.status, 'exists');
assert.equal((await as(B, `select count(*)::int n from notifications where type='recommendation_added'`)).rows[0].n, 1);
ok('recommendation → watchlist with "recommended by", dedupe, sender notified');
const wid = (await as(A, `select mark_as_watched($1) id`, [radd.watchlist_id])).rows[0].id;
assert.equal((await as(A, 'select recommended_by from watch_history where id=$1', [wid])).rows[0].recommended_by, B); ok('recommender carried into diary');

// unfriend
await as(B, `delete from friendships`);
assert.equal((await as(A, 'select count(*)::int n from friendships')).rows[0].n, 0); ok('remove friend');

// ── Phase 1: half-star ratings ──
const hh = (await as(A, `select log_watch($1, '2026-11-20', 3.5, 'half') id`, [mid])).rows[0].id;
assert.equal(Number((await as(A, 'select rating from watch_history where id=$1', [hh])).rows[0].rating), 3.5); ok('half rating 3.5 accepted (log_watch)');
await as(A, `update watch_history set rating=0.5 where id=$1`, [hh]); ok('rating 0.5 accepted (update)');
await as(A, `update watch_history set rating=5 where id=$1`, [hh]); ok('rating 5 accepted');
await fails(A, `update watch_history set rating=0.3 where id=$1`, [hh], 'rating 0.3 rejected');
await fails(A, `update watch_history set rating=5.5 where id=$1`, [hh], 'rating 5.5 rejected');
await fails(A, `update watch_history set rating=0 where id=$1`, [hh], 'rating 0 rejected');
await fails(A, `update watch_history set rating=2.25 where id=$1`, [hh], 'rating 2.25 rejected');
await fails(A, `select log_watch($1, '2026-11-20', 0.3, null)`, [mid], 'log_watch with 0.3 rejected');
await as(A, `update watch_history set rating=null where id=$1`, [hh]); ok('rating can be cleared');
const wl3 = (await as(A, `select add_to_watchlist($1) r`, [mid])).rows[0].r;
const hm = (await as(A, `select mark_as_watched($1, null, 4.5, null) id`, [wl3.watchlist_id])).rows[0].id;
assert.equal(Number((await as(A, 'select rating from watch_history where id=$1', [hm])).rows[0].rating), 4.5); ok('mark_as_watched accepts 4.5');
await fails(null, `select log_watch($1, null, 4, null)`, [mid], 'anon cannot call log_watch');

// ── Phase 1: blog posts (visibility follows the author's profile privacy) ──
const G = '44444444-4444-4444-4444-444444444444';
await db.query(`insert into auth.users (id, email, is_anonymous) values ($1, null, true)`, [G]); GUESTS.add(G);
const fr2 = (await as(A, `select send_friend_request($1) r`, [B])).rows[0].r;
await as(B, `select respond_friend_request($1, true)`, [fr2.id]); // A and B are friends again; C is a stranger
const postId = (await as(A, `insert into blog_posts (tmdb_id, title, poster_path, post_title, body, has_spoilers)
  values (27205, 'Inception', '/p.jpg', 'Dreams within dreams', 'That ending…', true) returning id`)).rows[0].id;
const post = (await as(A, 'select * from blog_posts where id=$1', [postId])).rows[0];
assert.equal(post.author_id, A); assert.equal(post.media_type, 'movie'); ok('author creates a post (author_id defaults to self, media_type movie)');
const seen = async (u) => (await as(u, 'select count(*)::int n from blog_posts')).rows[0].n;
await as(A, `update profiles set privacy='friends' where id=$1`, [A]);
assert.equal(await seen(A), 1); assert.equal(await seen(B), 1); assert.equal(await seen(C), 0); assert.equal(await seen(G), 0);
ok('privacy friends: author + friend read, stranger and guest cannot');
await as(A, `update profiles set privacy='public' where id=$1`, [A]);
assert.equal(await seen(B), 1); assert.equal(await seen(C), 1); assert.equal(await seen(G), 1);
ok('privacy public: every signed-in user reads');
await fails(null, 'select * from blog_posts', [], 'anon cannot read posts even when public');
await as(A, `update profiles set privacy='private' where id=$1`, [A]);
assert.equal(await seen(A), 1); assert.equal(await seen(B), 0); assert.equal(await seen(C), 0);
ok('privacy private: only the author reads');
await as(A, `update profiles set show_diary=false, privacy='public' where id=$1`, [A]);
assert.equal(await seen(C), 1); ok('"share my diary" off does not hide public posts');
await as(A, `update profiles set show_diary=true, privacy='friends' where id=$1`, [A]);
await fails(G, `insert into blog_posts (tmdb_id, title, post_title, body) values (1, 'X', 'Guest post', 'hi')`, [], 'guest cannot insert a post');
await as(C, `insert into blog_posts (tmdb_id, title, post_title, body) values (1, 'X', 'Real user post', 'hi')`); ok('non-guest stranger can post on their own profile');
await fails(C, `insert into blog_posts (author_id, tmdb_id, title, post_title, body) values ($1, 1, 'X', 'Forged', 'hi')`, [A], 'posting as someone else');
await fails(A, `insert into blog_posts (tmdb_id, title, post_title, body) values (1, 'X', 'Empty', '   ')`, [], 'empty body rejected');
await fails(A, `insert into blog_posts (tmdb_id, title, post_title, body) values (1, 'X', $1, 'b')`, ['x'.repeat(121)], 'post title over 120 chars rejected');
await fails(A, `insert into blog_posts (tmdb_id, title, post_title, body) values (1, 'X', 't', $1)`, ['x'.repeat(10001)], 'body over 10000 chars rejected');
await fails(A, `insert into blog_posts (tmdb_id, media_type, title, post_title, body) values (1, 'book', 'X', 't', 'b')`, [], 'unknown media_type rejected');
await as(A, `insert into blog_posts (tmdb_id, media_type, title, post_title, body) values (1399, 'tv', 'Game of Thrones', 'Series ready', 'b')`); ok('media_type tv accepted (Phase 2 ready)');
await as(A, `update blog_posts set post_title='Edited', has_spoilers=false where id=$1`, [postId]);
assert.equal((await as(A, 'select post_title from blog_posts where id=$1', [postId])).rows[0].post_title, 'Edited'); ok('author edits own post');
await fails(A, `update blog_posts set author_id=$1 where id=$2`, [B, postId], 'changing a post author (column grant)');
assert.equal((await as(B, `update blog_posts set body='hack' where id=$1 returning id`, [postId])).rows.length, 0); ok('blocked: friend editing post (0 rows)');
assert.equal((await as(B, `delete from blog_posts where id=$1 returning id`, [postId])).rows.length, 0); ok('blocked: friend deleting post (0 rows)');
await as(A, `delete from blog_posts where id=$1`, [postId]);
assert.equal((await as(A, 'select count(*)::int n from blog_posts where id=$1', [postId])).rows[0].n, 0); ok('author deletes own post');
await as(B, `delete from friendships`);


// ── Phase 2: TV series — (tmdb_id, media_type) identity, id collisions, old-signature RPCs ──
{
  // 1399 is both a TMDB movie id and Game of Thrones' TV id.
  const oldSig = (await as(A, `select upsert_movie(1399,'Some Movie 1399','2001-01-01',null,null,'old client',array['Drama'],100) id`)).rows[0].id;
  const tvId = (await as(A, `select upsert_movie(p_tmdb_id => 1399, p_title => 'Game of Thrones', p_release_date => '2011-04-17', p_genres => array['Drama'], p_runtime => 60, p_media_type => 'tv', p_number_of_seasons => 8, p_number_of_episodes => 73) id`)).rows[0].id;
  assert.notEqual(oldSig, tvId); ok('same tmdb_id as movie and series → two cache rows');
  const rows = (await as(A, `select media_type, number_of_seasons, number_of_episodes from movies where tmdb_id=1399 order by media_type`)).rows;
  assert.deepEqual(rows.map((r) => r.media_type), ['movie', 'tv']);
  assert.equal(rows[0].number_of_seasons, null); assert.equal(rows[1].number_of_seasons, 8); assert.equal(rows[1].number_of_episodes, 73);
  ok('old 8-argument upsert_movie defaults to movie; series keeps season/episode counts');
  assert.equal((await as(A, `select upsert_movie(1399,'Some Movie 1399 (renamed)') id`)).rows[0].id, oldSig);
  assert.equal((await as(A, `select upsert_movie(p_tmdb_id => 1399, p_title => 'Game of Thrones', p_media_type => 'tv') id`)).rows[0].id, tvId);
  assert.equal((await as(A, `select number_of_seasons n from movies where id=$1`, [tvId])).rows[0].n, 8);
  ok('re-upserting each type returns its own row (counts kept when not re-sent)');
  await fails(A, `select upsert_movie(p_tmdb_id => 5, p_title => 'X', p_media_type => 'book')`, [], 'unknown media type in upsert_movie');
  await fails(null, `select upsert_movie(p_tmdb_id => 5, p_title => 'X', p_media_type => 'tv')`, [], 'anon cannot upsert');
  await fails(A, `insert into movies (tmdb_id, media_type, title) values (1399, 'tv', 'dup')`, [], 'direct cache insert still blocked');

  // watchlist: movie and series with the same tmdb_id coexist; each deduplicates separately
  const wm = (await as(A, `select add_to_watchlist($1) r`, [oldSig])).rows[0].r;
  const wt = (await as(A, `select add_to_watchlist($1, 'currently_watching') r`, [tvId])).rows[0].r;
  assert.equal(wm.status, 'added'); assert.equal(wt.status, 'added');
  assert.equal((await as(A, `select add_to_watchlist($1) r`, [tvId])).rows[0].r.status, 'exists');
  const wl = (await as(A, `select w.media_type, m.tmdb_id from watchlist w join movies m on m.id=w.movie_id where m.tmdb_id=1399 order by w.media_type`)).rows;
  assert.deepEqual(wl.map((r) => r.media_type), ['movie', 'tv']); ok('watchlist holds movie 1399 and series 1399 side by side, deduped per type');
  await fails(A, `update watchlist set media_type='movie' where id=$1`, [wt.watchlist_id], 'client cannot rewrite watchlist media_type (column grant)');

  // diary: old mark_as_watched / log_watch signatures; media_type comes from the title
  const hTv = (await as(A, `select mark_as_watched($1, '2026-11-25', 4.5, 'S1-8') id`, [wt.watchlist_id])).rows[0].id;
  const hMv = (await as(A, `select log_watch($1, '2026-11-26', 3, null) id`, [oldSig])).rows[0].id;
  const hrows = (await as(A, `select id, media_type, tmdb_id, title from watch_history where id in ($1,$2)`, [hTv, hMv])).rows;
  assert.equal(hrows.find((r) => r.id === hTv).media_type, 'tv'); assert.equal(hrows.find((r) => r.id === hMv).media_type, 'movie');
  assert.equal((await as(A, `select count(*)::int n from watchlist where movie_id=$1`, [oldSig])).rows[0].n, 0);
  ok('mark_as_watched / log_watch (old signatures) log series vs movie correctly; log clears only that title');
  assert.equal((await as(A, `select count(*)::int n from watch_history where tmdb_id=1399 and media_type='tv'`)).rows[0].n, 1);
  assert.equal((await as(A, `select count(*)::int n from watch_history where tmdb_id=1399 and media_type='movie'`)).rows[0].n, 1);
  ok('diary lookups by (tmdb_id, media_type) do not mix the two');
  await fails(A, `update watch_history set media_type='movie' where id=$1`, [hTv], 'client cannot rewrite diary media_type');
  const summ = (await as(A, `select get_profile_summary($1) s`, [A])).rows[0].s;
  assert.equal(summ.watched_series_count, 1); assert.ok(summ.watched_movies_count >= 1);
  assert.equal(summ.watched_count, summ.watched_movies_count + summ.watched_series_count); ok('profile summary splits movies vs series');

  // recommendations in chat support series (old send_recommendation signature)
  const f3 = (await as(A, `select send_friend_request($1) r`, [B])).rows[0].r;
  await as(B, `select respond_friend_request($1, true)`, [f3.id]);
  const conv3 = (await as(B, `select get_or_create_conversation($1) id`, [A])).rows[0].id;
  const tvForB = (await as(B, `select upsert_movie(p_tmdb_id => 1668, p_title => 'Friends', p_media_type => 'tv', p_number_of_seasons => 10) id`)).rows[0].id;
  const m3 = (await as(B, `select send_recommendation($1,$2,'Sitcom night') id`, [conv3, tvForB])).rows[0].id;
  const rec3 = (await as(A, `select r.* from movie_recommendations r join messages m on m.recommendation_id=r.id where m.id=$1`, [m3])).rows[0];
  assert.equal(rec3.media_type, 'tv');
  const n3 = (await as(A, `select data from notifications where type='recommendation' and entity_id=$1`, [rec3.id])).rows[0].data;
  assert.equal(n3.media_type, 'tv'); assert.equal(n3.tmdb_id, 1668);
  const ra = (await as(A, `select add_to_watchlist(null, 'want_to_watch', $1) r`, [rec3.id])).rows[0].r;
  assert.equal(ra.status, 'added');
  assert.equal((await as(A, `select media_type from watchlist where id=$1`, [ra.watchlist_id])).rows[0].media_type, 'tv');
  const nb = (await as(B, `select data from notifications where type='recommendation_added' and entity_id=$1`, [rec3.id])).rows[0].data;
  assert.equal(nb.media_type, 'tv'); ok('series recommendation in chat → recipient watchlist (tv), notifications carry media_type');
  await fails(G, `select send_recommendation($1,$2,null)`, [conv3, tvForB], 'guest cannot recommend');
  await as(B, `delete from friendships`);

  // series blog posts are separate from a movie with the same id
  await as(A, `update profiles set privacy='public' where id=$1`, [A]);
  await as(A, `insert into blog_posts (tmdb_id, media_type, title, post_title, body) values (1399, 'movie', 'Some Movie 1399', 'Movie post', 'b')`);
  assert.equal((await as(C, `select count(*)::int n from blog_posts where tmdb_id=1399 and media_type='tv'`)).rows[0].n, 1);
  assert.equal((await as(C, `select count(*)::int n from blog_posts where tmdb_id=1399 and media_type='movie'`)).rows[0].n, 1);
  ok('blog posts filtered by (tmdb_id, media_type)');
  await as(A, `update profiles set privacy='friends' where id=$1`, [A]);
  // guests can track series too
  const gTv = (await as(G, `select upsert_movie(p_tmdb_id => 1396, p_title => 'Breaking Bad', p_media_type => 'tv') id`)).rows[0].id;
  assert.equal((await as(G, `select add_to_watchlist($1) r`, [gTv])).rows[0].r.status, 'added');
  assert.equal((await as(G, `select media_type from watchlist`)).rows[0].media_type, 'tv'); ok('guest can watchlist a series');
}

// ── Optional watched date (20261205000000_optional_watch_date) ──
if (migFiles.some((f) => f.includes('20261205000000'))) {
  const nWl = (await as(A, `select add_to_watchlist($1) r`, [mid])).rows[0].r;
  const hNull = (await as(A, `select mark_as_watched($1, null, 4, 'no date') id`, [nWl.watchlist_id])).rows[0].id;
  assert.equal((await as(A, 'select watched_on from watch_history where id=$1', [hNull])).rows[0].watched_on, null); ok('mark_as_watched with NULL date stores an undated entry');
  const lNull = (await as(A, `select log_watch($1, null, null, null) id`, [mid])).rows[0].id;
  assert.equal((await as(A, 'select watched_on from watch_history where id=$1', [lNull])).rows[0].watched_on, null); ok('log_watch with NULL date stores an undated entry');
  const lOmit = (await as(A, `select log_watch(p_movie_id => $1, p_rating => 3) id`, [mid])).rows[0].id;
  assert.equal((await as(A, 'select watched_on = current_date t from watch_history where id=$1', [lOmit])).rows[0].t, true); ok('log_watch with the date param omitted → today (old clients)');
  const lPast = (await as(A, `select log_watch($1, '2025-01-02', null, null) id`, [mid])).rows[0].id;
  assert.equal((await as(A, `select watched_on::text d from watch_history where id=$1`, [lPast])).rows[0].d, '2025-01-02'); ok('explicit past date stored as given');
  await fails(A, `select log_watch($1, current_date + 5, null, null)`, [mid], 'log_watch with a future date rejected');
  const fWl = (await as(A, `select add_to_watchlist($1) r`, [mid])).rows[0].r;
  await fails(A, `select mark_as_watched($1, current_date + 5, null, null)`, [fWl.watchlist_id], 'mark_as_watched with a future date rejected');
  assert.equal((await as(A, 'select count(*)::int n from watchlist where id=$1', [fWl.watchlist_id])).rows[0].n, 1); ok('failed mark_as_watched leaves the watchlist entry (atomic)');
  await as(A, 'delete from watchlist where id=$1', [fWl.watchlist_id]);
  await as(A, `update watch_history set watched_on=null where id=$1`, [lPast]);
  assert.equal((await as(A, 'select watched_on from watch_history where id=$1', [lPast])).rows[0].watched_on, null); ok('edit can clear the date (update watched_on = null)');
  await as(A, `update watch_history set watched_on='2025-01-02' where id=$1`, [lPast]); ok('edit can set the date again');
  await fails(A, `update watch_history set watched_on=current_date + 5 where id=$1`, [lPast], 'editing to a future date rejected');
  // diary order: dated desc, then undated (nulls last) by created_at desc — and the index matches it
  const order = (await as(A, `select id, watched_on from watch_history where user_id=$1 order by watched_on desc nulls last, created_at desc`, [A])).rows;
  const firstNull = order.findIndex((r) => r.watched_on === null);
  assert.ok(firstNull > 0 && order.slice(firstNull).every((r) => r.watched_on === null)); ok('undated entries sort after dated ones (nulls last)');
  const idx = (await db.query(`select indexdef from pg_indexes where indexname='history_user_date_idx'`)).rows[0].indexdef;
  assert.match(idx, /watched_on DESC NULLS LAST, created_at DESC/); ok('diary index is (user_id, watched_on desc nulls last, created_at desc)');
  const nChecks = (await db.query(`select count(*)::int n from pg_constraint where conrelid='public.watch_history'::regclass and contype='c' and pg_get_constraintdef(oid) ilike '%watched_on%'`)).rows[0].n;
  assert.equal(nChecks, 1); ok('exactly one future-date check on watched_on');
  const sigs = (await db.query(`select proname, pg_get_function_identity_arguments(p.oid) a from pg_proc p where proname in ('mark_as_watched','log_watch') order by 1`)).rows;
  assert.deepEqual(sigs.map((r) => `${r.proname}(${r.a})`), ['log_watch(p_movie_id uuid, p_watched_on date, p_rating numeric, p_note text)', 'mark_as_watched(p_watchlist_id uuid, p_watched_on date, p_rating numeric, p_note text)']);
  ok('RPC signatures unchanged (one overload each)');
  await fails(null, `select log_watch($1, null, null, null)`, [mid], 'anon still cannot call log_watch');
  const profSum = (await as(A, `select get_profile_summary($1) s`, [A])).rows[0].s;
  assert.equal(profSum.watched_count, (await as(A, 'select count(*)::int n from watch_history')).rows[0].n); ok('profile watched_count includes undated entries');
  await as(A, 'delete from watch_history where id = any($1)', [[hNull, lNull, lOmit, lPast]]);
}

// ── Phase 3: episode tracking, Continue Watching, friends' watchlists (20261206000000_phase3) ──
if (migFiles.some((f) => f.includes('20261206000000'))) {
  // clean slate for the social part: A and B friends, C a stranger, G a guest
  await db.query('delete from friendships');
  await db.query(`insert into friendships (requester_id, addressee_id, status) values ($1, $2, 'accepted')`, [A, B]);
  await db.query(`update profiles set privacy='friends', show_diary=true where id = any($1)`, [[A, B, C]]);
  const ended = (await as(A, `select upsert_movie(p_tmdb_id => 90001, p_title => 'Short Ended Show', p_media_type => 'tv', p_number_of_seasons => 2, p_number_of_episodes => 5) id`)).rows[0].id;
  const running = (await as(A, `select upsert_movie(p_tmdb_id => 90002, p_title => 'Running Show', p_media_type => 'tv', p_number_of_seasons => 1, p_number_of_episodes => 3) id`)).rows[0].id;
  const film = (await as(A, `select upsert_movie(90003, 'Some Film', null, null, null, null, array['Drama'], 100) id`)).rows[0].id;
  const set = (u, movie, eps, watched, total, ls, le, status, on = null) => as(u,
    `select set_episode_progress($1, $2::jsonb, $3, $4, $5, $6, $7, $8) r`, [movie, JSON.stringify(eps), watched, total, ls, le, status, on]).then((x) => x.rows[0].r);
  const wlRow = async (u, movie) => (await as(u, 'select status from watchlist where user_id=$1 and movie_id=$2', [u, movie])).rows[0] ?? null;
  const diaryN = async (u, movie) => (await as(u, 'select count(*)::int n from watch_history where user_id=$1 and movie_id=$2', [u, movie])).rows[0].n;

  // ended show: S1 = 3 episodes, S2 = 2 episodes, plus a special S0E1 (not counted)
  let r = await set(A, ended, [{ s: 1, e: 1 }], true, 5, 2, 2, 'Ended');
  assert.equal(r.state, 'watching'); assert.equal(r.watched_count, 1);
  assert.equal((await wlRow(A, ended))?.status, 'currently_watching'); ok('marking an episode puts the series on the watchlist as watching');
  await as(A, `update watchlist set status='want_to_watch' where user_id=$1 and movie_id=$2`, [A, ended]);
  r = await set(A, ended, [{ s: 1, e: 2 }, { s: 1, e: 3 }, { s: 0, e: 1 }], true, 5, 2, 2, 'Ended');
  assert.equal(r.watched_count, 3); assert.equal((await wlRow(A, ended)).status, 'currently_watching'); ok('season batch marks; specials (S0) not counted; want_to_watch → watching');
  r = await set(A, ended, [{ s: 1, e: 1 }], true, 5, 2, 2, 'Ended');
  assert.equal(r.watched_count, 3); ok('re-marking an episode is a no-op (unique per episode)');
  await fails(A, `insert into episode_progress (user_id, tmdb_id, season_number, episode_number) values ($1, 90001, 2, 1)`, [A], 'direct episode insert (RPC only)');
  await fails(A, `update series_progress set state='completed' where user_id=$1`, [A], 'direct series_progress update (RPC only)');
  await fails(A, `delete from episode_progress where user_id=$1`, [A], 'direct episode delete (RPC only)');
  await fails(A, `select set_episode_progress($1, '[{"s":1,"e":0}]'::jsonb)`, [ended], 'episode 0 rejected');
  await fails(A, `select set_episode_progress($1, '[{"s":"x","e":1}]'::jsonb)`, [ended], 'non-numeric season rejected');
  await fails(A, `select set_episode_progress($1, '[{"s":1,"e":1}]'::jsonb)`, [film], 'episode tracking on a movie rejected');
  await fails(null, `select set_episode_progress($1, '[{"s":1,"e":1}]'::jsonb)`, [ended], 'anon cannot track episodes');

  // complete the ended show → one diary entry, off the watchlist
  r = await set(A, ended, [{ s: 2, e: 1 }, { s: 2, e: 2 }], true, 5, 2, 2, 'Ended', '2026-12-01');
  assert.equal(r.state, 'completed'); assert.equal(r.logged, true); assert.ok(r.diary_id);
  assert.equal(await diaryN(A, ended), 1); assert.equal(await wlRow(A, ended), null);
  const dEntry = (await as(A, 'select watched_on::text d, rating, media_type from watch_history where id=$1', [r.diary_id])).rows[0];
  assert.deepEqual([dEntry.d, dEntry.rating, dEntry.media_type], ['2026-12-01', null, 'tv']); ok('ended + all aired watched → diary once (date given, no rating, tv) and removed from watchlist');
  const firstDiary = r.diary_id;
  r = await set(A, ended, [{ s: 2, e: 2 }], true, 5, 2, 2, 'Ended');
  assert.equal(r.logged, false); assert.equal(await diaryN(A, ended), 1); ok('completion RPC is idempotent (re-run → no second diary entry)');
  r = await set(A, ended, [{ s: 2, e: 2 }], false, 5, 2, 2, 'Ended');
  assert.equal(r.state, 'watching'); assert.equal(await diaryN(A, ended), 1); assert.equal(await wlRow(A, ended), null);
  ok('unmarking after completion keeps the diary entry and does not re-add to the watchlist');
  r = await set(A, ended, [{ s: 2, e: 2 }], true, 5, 2, 2, 'Ended');
  assert.equal(r.state, 'completed'); assert.equal(r.logged, false); assert.equal(r.diary_id, firstDiary); assert.equal(await diaryN(A, ended), 1);
  ok('re-completing after an unmark → still exactly one diary entry');
  await as(A, 'delete from watch_history where id=$1', [firstDiary]);
  r = await set(A, ended, [], false, 5, 2, 2, 'Ended');
  assert.equal(r.logged, true); assert.equal(await diaryN(A, ended), 1); ok('if the user deleted that diary entry, the next evaluation logs it again (once)');
  await as(A, 'select log_watch($1)', [ended]);
  assert.equal(await diaryN(A, ended), 2); ok('manual rewatch logs still work alongside (separate entries)');

  // returning show: caught up keeps it on the watchlist
  r = await set(A, running, [{ s: 1, e: 1 }, { s: 1, e: 2 }], true, 2, 1, 2, 'Returning Series');
  assert.equal(r.state, 'caught_up'); assert.equal(r.logged, false); assert.equal(await diaryN(A, running), 0);
  assert.equal((await wlRow(A, running)).status, 'currently_watching'); ok('returning + all aired watched → caught up, stays on the watchlist, no diary entry');
  r = await set(A, running, [], false, 3, 1, 3, 'Returning Series');
  assert.equal(r.state, 'watching'); ok('a new aired episode turns caught-up back into watching (re-evaluate with empty list)');
  r = await set(A, running, [{ s: 1, e: 4 }], true, 3, 1, 3, 'Returning Series');
  assert.equal(r.watched_count, 3); assert.equal(r.aired_watched, 2); assert.equal(r.state, 'watching'); ok('an unaired episode does not count toward aired progress');
  r = await set(A, running, [{ s: 1, e: 3 }], true, 3, 1, 3, 'In Production');
  assert.equal(r.state, 'caught_up'); ok('In Production counts as still running');
  r = await set(A, running, [], false, 4, 1, 4, 'Ended');
  assert.equal(r.state, 'completed'); assert.equal(r.logged, true); assert.equal(await wlRow(A, running), null); ok('show ends after the user caught up → logged on the next evaluation');
  const untracked = (await as(A, `select upsert_movie(p_tmdb_id => 90004, p_title => 'Untracked', p_media_type => 'tv') id`)).rows[0].id;
  const none = (await as(A, `select set_episode_progress($1, '[]'::jsonb, false, 1, 1, 1, 'Ended') r`, [untracked])).rows[0].r;
  assert.equal(none.state, 'not_started'); assert.equal((await as(A, 'select count(*)::int n from series_progress where tmdb_id=90004')).rows[0].n, 0); ok('re-evaluating an untracked show creates nothing');

  // Continue Watching inputs: a movie in progress = watchlist status currently_watching
  const fw = (await as(A, `select add_to_watchlist($1, 'currently_watching') r`, [film])).rows[0].r;
  const fin = (await as(A, 'select mark_as_watched(p_watchlist_id => $1) id', [fw.watchlist_id])).rows[0].id;
  assert.equal((await as(A, 'select watched_on = current_date t from watch_history where id=$1', [fin])).rows[0].t, true); ok('in-progress movie → Mark watched finishes into the diary as today');

  // visibility: episode/series progress + watchlist follow the diary rule
  const mid90 = (await as(B, `select upsert_movie(p_tmdb_id => 90005, p_title => 'B Show', p_media_type => 'tv') id`)).rows[0].id;
  await set(B, mid90, [{ s: 1, e: 1 }], true, 10, 1, 10, 'Returning Series');
  const peek = async (viewer) => (await as(viewer, `select (select count(*) from episode_progress where user_id=$1)::int e, (select count(*) from series_progress where user_id=$1)::int s,
    (select count(*) from watchlist where user_id=$1)::int w`, [B])).rows[0];
  assert.deepEqual(await peek(A), { e: 1, s: 1, w: 1 }); ok('friend reads friend\'s watchlist + episode progress (privacy friends)');
  assert.deepEqual(await peek(C), { e: 0, s: 0, w: 0 }); ok('stranger cannot read a friends-only watchlist / progress');
  assert.deepEqual(await peek(G), { e: 0, s: 0, w: 0 }); ok('guest cannot read a friends-only watchlist / progress');
  await as(B, `update profiles set privacy='public' where id=$1`, [B]);
  assert.deepEqual(await peek(C), { e: 1, s: 1, w: 1 }); ok('public profile: any signed-in user reads watchlist + progress');
  await as(B, `update profiles set show_diary=false where id=$1`, [B]);
  assert.deepEqual(await peek(A), { e: 0, s: 0, w: 0 }); ok('"share my diary" off hides watchlist + progress, even from friends');
  await as(B, `update profiles set show_diary=true, privacy='private' where id=$1`, [B]);
  assert.deepEqual(await peek(A), { e: 0, s: 0, w: 0 }); assert.deepEqual(await peek(B), { e: 1, s: 1, w: 1 }); ok('private: only the owner reads');
  await as(B, `update profiles set privacy='friends' where id=$1`, [B]);

  // guests: can track their own episodes; stay invisible even if they flip their privacy to public
  const gShow = (await as(G, `select upsert_movie(p_tmdb_id => 90006, p_title => 'Guest Show', p_media_type => 'tv') id`)).rows[0].id;
  r = await set(G, gShow, [{ s: 1, e: 1 }], true, 2, 1, 2, 'Ended');
  assert.equal(r.state, 'watching'); assert.equal((await as(G, 'select count(*)::int n from episode_progress')).rows[0].n, 1); ok('guest can track episodes on their own account');
  await as(G, `update profiles set privacy='public', show_diary=true where id=$1`, [G]);
  assert.equal((await as(A, 'select count(*)::int n from episode_progress where user_id=$1', [G])).rows[0].n, 0);
  assert.equal((await as(A, 'select count(*)::int n from series_progress where user_id=$1', [G])).rows[0].n, 0); ok('guest progress stays hidden from others even with privacy public');

  const sigs = (await db.query(`select proname, pg_get_function_identity_arguments(p.oid) a from pg_proc p where pronamespace='public'::regnamespace and proname in ('mark_as_watched','log_watch','add_to_watchlist','upsert_movie','set_episode_progress') order by 1`)).rows;
  assert.equal(sigs.length, 5); ok('one overload each for the existing RPCs + set_episode_progress (no breaking signature change)');
}

// storage
await as(A, `insert into storage.objects (bucket_id, name) values ('avatars', $1)`, [`${A}/me.png`]);
await fails(A, `insert into storage.objects (bucket_id, name) values ('avatars', $1)`, [`${B}/x.png`], 'uploading into another user\'s avatar folder');

// ── Upgrade path: existing integer ratings survive the Phase 1 migration ──
{
  const db2 = new PGlite({ extensions: { citext, pg_trgm } });
  await db2.exec(STUBS);
  const before = migFiles.filter((f) => f.split('/').pop() < '20261203000000');
  const phase1 = migFiles.find((f) => f.includes('20261203000000'));
  if (phase1 && !process.env.MIG) {
    for (const f of before) await db2.exec(readFileSync(f, 'utf8'));
    await db2.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1,'old@x.io','{"username":"old"}')`, [A]);
    await db2.exec(`insert into movies (id, tmdb_id, title) values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 5, 'Old')`);
    await db2.exec(`insert into watch_history (user_id, movie_id, tmdb_id, title, rating) values
      ('${A}', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 5, 'Old', 4), ('${A}', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 5, 'Old', null)`);
    await db2.exec(readFileSync(phase1, 'utf8'));
    const r = (await db2.query(`select rating::text r from watch_history order by rating nulls last`)).rows.map((x) => x.r);
    assert.deepEqual(r, ['4.0', null]); ok('existing ratings kept through the migration (4 → 4.0, null stays null)');
    const t = (await db2.query(`select data_type, numeric_precision p, numeric_scale s from information_schema.columns where table_name='watch_history' and column_name='rating'`)).rows[0];
    assert.equal(t.data_type, 'numeric'); assert.equal(t.p, 2); assert.equal(t.s, 1); ok('rating column is numeric(2,1)');
  }
}


// ── Upgrade path: Phase 2 migration on a database with existing movie data ──
{
  const db3 = new PGlite({ extensions: { citext, pg_trgm } });
  await db3.exec(STUBS);
  const p2 = migFiles.find((f) => f.includes('20261204000000'));
  if (p2 && !process.env.MIG) {
    for (const f of migFiles.filter((f) => f < p2)) await db3.exec(readFileSync(f, 'utf8'));
    await db3.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1,'u1@x.io','{"username":"uone"}'), ($2,'u2@x.io','{"username":"utwo"}')`, [A, B]);
    await db3.exec(`insert into movies (id, tmdb_id, title, runtime) values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 1399, 'Old movie', 90), ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 7, 'Seven', 100)`);
    await db3.exec(`insert into watchlist (user_id, movie_id) values ('${A}', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb')`);
    await db3.exec(`insert into watch_history (user_id, movie_id, tmdb_id, title, rating) values ('${A}', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 1399, 'Old movie', 4.5)`);
    await db3.exec(`insert into movie_recommendations (sender_id, recipient_id, movie_id) values ('${B}', '${A}', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb')`);
    const count = async () => (await db3.query(`select (select count(*) from movies)::int m, (select count(*) from watchlist)::int w, (select count(*) from watch_history)::int h, (select count(*) from movie_recommendations)::int r`)).rows[0];
    const before = await count();
    await db3.exec(readFileSync(p2, 'utf8'));
    assert.deepEqual(await count(), before); ok('phase 2 migration keeps every row (movies/watchlist/diary/recs counts unchanged)');
    const types = (await db3.query(`select (select array_agg(distinct media_type) from movies) m, (select array_agg(distinct media_type) from watchlist) w,
      (select array_agg(distinct media_type) from watch_history) h, (select array_agg(distinct media_type) from movie_recommendations) r`)).rows[0];
    assert.deepEqual([types.m, types.w, types.h, types.r], [['movie'], ['movie'], ['movie'], ['movie']]); ok('existing rows backfilled as movie');
    assert.equal(Number((await db3.query(`select rating from watch_history`)).rows[0].rating), 4.5); ok('existing ratings untouched');
    const sel = (await db3.query(`select pg_get_function_identity_arguments(p.oid) a from pg_proc p where proname='upsert_movie'`)).rows;
    assert.equal(sel.length, 1); ok('exactly one upsert_movie (no ambiguous overload for PostgREST)');
    await db3.exec(readFileSync(p2, 'utf8'));
    assert.deepEqual(await count(), before); ok('phase 2 migration is re-runnable (idempotent)');
  }
}

// ── Upgrade path: optional-date migration on a database with existing dated diary rows ──
{
  const db4 = new PGlite({ extensions: { citext, pg_trgm } });
  await db4.exec(STUBS);
  const p3 = migFiles.find((f) => f.includes('20261205000000'));
  if (p3 && !process.env.MIG) {
    for (const f of migFiles.filter((f) => f < p3)) await db4.exec(readFileSync(f, 'utf8'));
    await db4.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1,'u1@x.io','{"username":"uone"}')`, [A]);
    await db4.exec(`insert into movies (id, tmdb_id, title) values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 5, 'Old')`);
    await db4.exec(`insert into watch_history (user_id, movie_id, tmdb_id, title, watched_on, rating) values
      ('${A}', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 5, 'Old', '2026-01-15', 4), ('${A}', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 5, 'Old', '2025-06-01', null)`);
    const snap = async () => (await db4.query(`select id, watched_on::text d, rating::text r, updated_at::text u from watch_history order by id`)).rows;
    const before = await snap();
    await db4.exec(readFileSync(p3, 'utf8'));
    assert.deepEqual(await snap(), before); ok('optional-date migration leaves existing diary rows untouched');
    const col = (await db4.query(`select is_nullable, column_default from information_schema.columns where table_name='watch_history' and column_name='watched_on'`)).rows[0];
    assert.equal(col.is_nullable, 'YES'); ok('watched_on is nullable');
    await db4.exec(readFileSync(p3, 'utf8'));
    assert.deepEqual(await snap(), before); ok('optional-date migration is re-runnable (idempotent)');
  }
}

// ── Upgrade path: Phase 3 migration on a database with existing data ──
{
  const db5 = new PGlite({ extensions: { citext, pg_trgm } });
  await db5.exec(STUBS);
  const p4 = migFiles.find((f) => f.includes('20261206000000'));
  if (p4 && !process.env.MIG) {
    for (const f of migFiles.filter((f) => f < p4)) await db5.exec(readFileSync(f, 'utf8'));
    await db5.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1,'u1@x.io','{"username":"uone"}')`, [A]);
    await db5.exec(`insert into movies (id, tmdb_id, title, media_type) values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 5, 'Old', 'movie'), ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 6, 'Show', 'tv')`);
    await db5.exec(`insert into watchlist (user_id, movie_id, status) values ('${A}', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'currently_watching')`);
    await db5.exec(`insert into watch_history (user_id, movie_id, tmdb_id, title, watched_on, rating) values ('${A}', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 5, 'Old', '2026-01-15', 4.5)`);
    const snap = async () => (await db5.query(`select (select json_agg(w order by id) from watchlist w) w, (select json_agg(h order by id) from watch_history h) h, (select json_agg(p order by id) from profiles p) p`)).rows[0];
    const before = await snap();
    await db5.exec(readFileSync(p4, 'utf8'));
    assert.deepEqual(await snap(), before); ok('phase 3 migration leaves existing watchlist / diary / profiles untouched');
    await db5.exec(readFileSync(p4, 'utf8'));
    assert.deepEqual(await snap(), before); ok('phase 3 migration is re-runnable (idempotent)');
  }
}

console.log('\nAll database checks passed.');
