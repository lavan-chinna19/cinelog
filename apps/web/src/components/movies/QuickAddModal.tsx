'use client';
import { useState } from 'react';
import { BookmarkPlus, Check, Eye } from 'lucide-react';
import { titleKey, type TmdbMovie } from '@cinelog/shared';
import { getApi } from '@/lib/api';
import { Button, Modal, useToast } from '../ui';
import { WatchedFormModal } from './WatchedForm';
import { MovieSearch } from './MovieSearch';

export function QuickAddModal({ open, onClose, onChanged }: { open: boolean; onClose: () => void; onChanged?: () => void }) {
  const api = getApi();
  const toast = useToast();
  const [added, setAdded] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [logging, setLogging] = useState<TmdbMovie | null>(null);

  async function add(m: TmdbMovie) {
    const key = titleKey(m.media_type, m.tmdb_id);
    setBusy(key);
    try {
      const r = await api.watchlist.add(m);
      setAdded((s) => new Set(s).add(key));
      toast(r.status === 'exists' ? `${m.title} is already in your watchlist` : `Added ${m.title} to your watchlist`, r.status === 'exists' ? 'info' : 'success');
      onChanged?.();
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(null); }
  }

  return (
    <>
      <Modal open={open && !logging} onClose={onClose} title="Quick Add" wide>
        <MovieSearch renderAction={(m) => { const k = titleKey(m.media_type, m.tmdb_id); return (
          <>
            <Button size="sm" variant={added.has(k) ? 'secondary' : 'primary'} loading={busy === k} onClick={() => add(m)} disabled={added.has(k)}>
              {added.has(k) ? <><Check className="h-4 w-4" /> In watchlist</> : <><BookmarkPlus className="h-4 w-4" /> Watchlist</>}
            </Button>
            <Button size="sm" variant="lavender" onClick={() => setLogging(m)}><Eye className="h-4 w-4" /> Log as watched</Button>
          </>
        ); }} />
      </Modal>
      <WatchedFormModal open={!!logging} onClose={() => setLogging(null)} title={`Log “${logging?.title ?? ''}”`} submitLabel="Add to diary"
        onSubmit={async (v) => {
          await api.diary.log(logging!, { watched_on: v.watched_on, rating: v.rating, note: v.note });
          toast(`${logging!.title} added to your diary`); onChanged?.();
        }} />
    </>
  );
}
