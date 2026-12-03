'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { AlertTriangle, Eye, Pencil, PenLine, Trash2 } from 'lucide-react';
import { BLOG_LIMITS, timeAgo, validateBlogPost, type BlogPost, type TmdbMovie } from '@cinelog/shared';
import { getApi } from '@/lib/api';
import { Avatar, Badge, Button, Input, Modal, Poster, Textarea, useToast } from '../ui';
import { movieHref } from '../movies/MovieCard';

/** One post. Spoiler posts stay blurred until the reader taps to reveal. */
export function BlogPostCard({ post, mine, showMovie, onEdit, onDelete }: {
  post: BlogPost; mine?: boolean; showMovie?: boolean; onEdit?: () => void; onDelete?: () => void;
}) {
  const [revealed, setRevealed] = useState(!post.has_spoilers || !!mine);
  return (
    <article className="rounded-2xl border border-line bg-surface/60 p-4 animate-fade-up">
      <header className="flex items-start gap-3">
        {showMovie
          ? <Link href={movieHref(post.tmdb_id, post.media_type)} className="shrink-0"><Poster path={post.poster_path} title={post.title} size="w154" className="w-12" /></Link>
          : post.author ? <Link href={`/u/${post.author.username}`}><Avatar url={post.author.avatar_url} name={post.author.username} size={36} /></Link> : null}
        <div className="min-w-0 flex-1">
          <h3 className="font-heading text-base font-semibold leading-snug">{post.post_title}</h3>
          <p className="text-xs text-ink-muted">
            {showMovie
              ? <>on <Link href={movieHref(post.tmdb_id, post.media_type)} className="text-lavender hover:underline">{post.title}</Link></>
              : post.author ? <>by <Link href={`/u/${post.author.username}`} className="text-lavender hover:underline">@{post.author.username}</Link></> : null}
            {' · '}{timeAgo(post.created_at)}{post.updated_at !== post.created_at && new Date(post.updated_at).getTime() - new Date(post.created_at).getTime() > 60_000 ? ' · edited' : ''}
          </p>
        </div>
        {post.has_spoilers && <Badge tone="notify" className="shrink-0"><AlertTriangle className="h-3 w-3" /> Spoilers</Badge>}
      </header>
      <div className="relative mt-3">
        <p className={`whitespace-pre-wrap text-sm leading-relaxed transition ${revealed ? '' : 'pointer-events-none select-none blur-md'}`} aria-hidden={!revealed}>{post.body}</p>
        {!revealed && (
          <button type="button" onClick={() => setRevealed(true)}
            className="absolute inset-0 flex items-center justify-center gap-2 rounded-xl bg-bg/40 text-sm font-medium text-ink hover:bg-bg/30">
            <Eye className="h-4 w-4" /> Contains spoilers — tap to reveal
          </button>
        )}
      </div>
      {mine && (onEdit || onDelete) && (
        <div className="mt-3 flex gap-2 border-t border-line/60 pt-3">
          {onEdit && <Button size="sm" variant="ghost" onClick={onEdit}><Pencil className="h-3.5 w-3.5" /> Edit</Button>}
          {onDelete && <Button size="sm" variant="ghost" onClick={onDelete} className="hover:text-notify"><Trash2 className="h-3.5 w-3.5" /> Delete</Button>}
        </div>
      )}
    </article>
  );
}

/** Write or edit a post. */
export function BlogEditorModal({ open, onClose, movie, editing, onSaved }: {
  open: boolean; onClose: () => void; movie: Pick<TmdbMovie, 'tmdb_id' | 'title' | 'poster_path' | 'media_type'>;
  editing?: BlogPost | null; onSaved: (p: BlogPost) => void;
}) {
  const api = getApi();
  const toast = useToast();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [spoilers, setSpoilers] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (open) { setTitle(editing?.post_title ?? ''); setBody(editing?.body ?? ''); setSpoilers(editing?.has_spoilers ?? false); setErr(null); }
  }, [open, editing]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const v = { post_title: title, body, has_spoilers: spoilers };
    const msg = validateBlogPost(v); if (msg) return setErr(msg);
    setBusy(true); setErr(null);
    try {
      const saved = editing ? await api.blogs.update(editing.id, v) : await api.blogs.create(movie, v);
      toast(editing ? 'Post updated' : 'Post published');
      onSaved(saved); onClose();
    } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  }

  return (
    <Modal open={open} onClose={onClose} title={editing ? 'Edit post' : `Write about “${movie.title}”`}>
      <form onSubmit={submit} className="space-y-4">
        <Input label="Title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={BLOG_LIMITS.title} placeholder="What's the headline?" required />
        <Textarea label="Your post" rows={8} value={body} onChange={(e) => setBody(e.target.value)} maxLength={BLOG_LIMITS.body} placeholder="Thoughts, theories, favourite scenes…" />
        <div className="flex items-center justify-between text-xs text-ink-muted">
          <label className="flex cursor-pointer items-center gap-2 text-sm text-ink">
            <input type="checkbox" checked={spoilers} onChange={(e) => setSpoilers(e.target.checked)} className="h-4 w-4 accent-[#F0A35E]" />
            Contains spoilers (readers tap to reveal)
          </label>
          <span>{body.length.toLocaleString()} / {BLOG_LIMITS.body.toLocaleString()}</span>
        </div>
        <p className="text-xs text-ink-muted">Who can read it follows your profile privacy (Settings).</p>
        {err && <p className="text-sm text-notify">{err}</p>}
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button loading={busy}><PenLine className="h-4 w-4" /> {editing ? 'Save' : 'Publish'}</Button></div>
      </form>
    </Modal>
  );
}
