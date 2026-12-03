import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, Switch, View } from 'react-native';
import { BLOG_LIMITS, colors, timeAgo, titleHref, validateBlogPost, type BlogPost, type TmdbMovie } from '@cinelog/shared';
import { api } from '@/lib/supabase';
import { useToast } from './toast';
import { Avatar, Badge, Button, Card, Field, Poster, Sheet, T } from './ui';

/** One post. Spoiler posts are shown blurred until tapped. */
export function BlogPostCard({ post, mine, showMovie, onEdit, onDelete }: {
  post: BlogPost; mine?: boolean; showMovie?: boolean; onEdit?: () => void; onDelete?: () => void;
}) {
  const router = useRouter();
  const [revealed, setRevealed] = useState(!post.has_spoilers || !!mine);
  return (
    <Card style={{ gap: 10 }}>
      <View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
        {showMovie
          ? <Pressable onPress={() => router.push(titleHref(post.tmdb_id, post.media_type))}><Poster path={post.poster_path} size="w154" width={44} radius={6} /></Pressable>
          : post.author ? <Pressable onPress={() => router.push(`/user/${post.author!.username}`)}><Avatar url={post.author.avatar_url} name={post.author.username} size={34} /></Pressable> : null}
        <View style={{ flex: 1, gap: 2 }}>
          <T v="h3">{post.post_title}</T>
          <T v="small">
            {showMovie ? <T v="small" style={{ color: colors.lavender }}>{post.title}</T> : post.author ? <T v="small" style={{ color: colors.lavender }}>@{post.author.username}</T> : null}
            {' · '}{timeAgo(post.created_at)}
          </T>
        </View>
        {post.has_spoilers ? <Badge text="Spoilers" tone="amber" /> : null}
      </View>
      {revealed
        ? <T style={{ fontSize: 14, lineHeight: 21 }}>{post.body}</T>
        : <Pressable onPress={() => setRevealed(true)} accessibilityRole="button" accessibilityLabel="Contains spoilers, tap to reveal" style={{ minHeight: 64, justifyContent: "center" }}>
            {/* text-shadow blur: transparent glyphs + a soft shadow reads as blurred text on iOS and Android */}
            <T numberOfLines={5} style={{ fontSize: 14, lineHeight: 21, color: 'transparent', textShadowColor: 'rgba(232,234,240,.55)', textShadowOffset: { width: 0, height: 0 }, textShadowRadius: 10 }}>{post.body}</T>
            <View style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 99, backgroundColor: 'rgba(16,19,31,.85)', borderWidth: 1, borderColor: colors.border }}>
                <Ionicons name="eye-outline" size={16} color={colors.text} /><T v="small" style={{ color: colors.text }}>Spoilers · tap to reveal</T>
              </View>
            </View>
          </Pressable>}
      {mine && (onEdit || onDelete) ? (
        <View style={{ flexDirection: 'row', gap: 8, borderTopWidth: 1, borderColor: colors.border, paddingTop: 8 }}>
          {onEdit && <Button small variant="ghost" icon="create-outline" title="Edit" onPress={onEdit} />}
          {onDelete && <Button small variant="ghost" icon="trash-outline" title="Delete" onPress={onDelete} />}
        </View>
      ) : null}
    </Card>
  );
}

export function BlogEditorSheet({ visible, onClose, movie, editing, onSaved }: {
  visible: boolean; onClose: () => void; movie: Pick<TmdbMovie, 'tmdb_id' | 'title' | 'poster_path' | 'media_type'>;
  editing?: BlogPost | null; onSaved: (p: BlogPost) => void;
}) {
  const toast = useToast();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [spoilers, setSpoilers] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (visible) { setTitle(editing?.post_title ?? ''); setBody(editing?.body ?? ''); setSpoilers(editing?.has_spoilers ?? false); setErr(null); }
  }, [visible, editing]);
  async function submit() {
    const v = { post_title: title, body, has_spoilers: spoilers };
    const m = validateBlogPost(v); if (m) return setErr(m);
    setBusy(true); setErr(null);
    try {
      const saved = editing ? await api.blogs.update(editing.id, v) : await api.blogs.create(movie, v);
      toast(editing ? 'Post updated' : 'Post published'); onSaved(saved); onClose();
    } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  }
  return (
    <Sheet visible={visible} onClose={onClose} title={editing ? 'Edit post' : `Write about “${movie.title}”`}>
      <Field label="Title" value={title} onChangeText={setTitle} maxLength={BLOG_LIMITS.title} placeholder="What's the headline?" />
      <Field label="Your post" value={body} onChangeText={setBody} multiline maxLength={BLOG_LIMITS.body} placeholder="Thoughts, theories, favourite scenes…" style={{ minHeight: 160, textAlignVertical: 'top' }} />
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <T style={{ flex: 1 }}>Contains spoilers</T>
        <Switch value={spoilers} onValueChange={setSpoilers} trackColor={{ true: colors.amber, false: colors.border }} />
      </View>
      <T v="small">Who can read it follows your profile privacy (Settings).</T>
      {err && <T style={{ color: colors.notify }}>{err}</T>}
      <Button title={editing ? 'Save' : 'Publish'} icon="create-outline" loading={busy} onPress={submit} />
    </Sheet>
  );
}
