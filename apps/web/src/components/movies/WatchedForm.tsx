'use client';
import { useEffect, useState } from 'react';
import { todayISO, validateNote } from '@cinelog/shared';
import { Button, Input, Modal, StarRating, Textarea } from '../ui';

/** `watched_on: null` = logged without a date ("No date"). */
export interface WatchedValues { watched_on: string | null; rating: number | null; note: string }

/** Date + rating + note form shared by Mark as Watched, Log, Rewatch and Edit entry. */
export function WatchedFormModal({ open, onClose, title, initial, submitLabel = 'Save', onSubmit }: {
  open: boolean; onClose: () => void; title: string; initial?: Partial<WatchedValues>; submitLabel?: string;
  onSubmit: (v: WatchedValues) => Promise<void>;
}) {
  const [v, setV] = useState<WatchedValues>({ watched_on: todayISO(), rating: null, note: '' });
  // last date typed/picked, so ticking "No date" off again restores it
  const [lastDate, setLastDate] = useState(todayISO());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      // initial.watched_on: undefined → today (new log); null → the entry has no date (edit)
      const date = initial?.watched_on === undefined ? todayISO() : initial.watched_on;
      setV({ watched_on: date, rating: initial?.rating ?? null, note: initial?.note ?? '' });
      setLastDate(date ?? todayISO()); setErr(null);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const noDate = v.watched_on === null;
  function setNoDate(on: boolean) {
    if (on) { if (v.watched_on) setLastDate(v.watched_on); setV({ ...v, watched_on: null }); }
    else setV({ ...v, watched_on: lastDate });
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const noteErr = validateNote(v.note); if (noteErr) return setErr(noteErr);
    // an emptied date field means "No date" too
    const watched_on = v.watched_on ? v.watched_on : null;
    if (watched_on && !/^\d{4}-\d{2}-\d{2}$/.test(watched_on)) return setErr('Pick a valid date, or choose “No date”.');
    if (watched_on && watched_on > todayISO()) return setErr('The watched date can’t be in the future.');
    setBusy(true); setErr(null);
    try { await onSubmit({ ...v, watched_on }); onClose(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <Modal open={open} onClose={onClose} title={title}>
      <form onSubmit={submit} className="space-y-4">
        <div className="space-y-2">
          <div className="flex items-end gap-2">
            <div className="flex-1">
              <Input type="date" label="Watched on (optional)" name="watched_on" value={v.watched_on ?? ''} max={todayISO()} disabled={noDate}
                onChange={(e) => setV({ ...v, watched_on: e.target.value || null })}
                className={noDate ? 'opacity-50' : undefined} aria-describedby="watched-on-hint" />
            </div>
            {!noDate && <Button type="button" variant="ghost" className="h-11" onClick={() => setNoDate(true)} aria-label="Clear the watched date">Clear</Button>}
          </div>
          <label className="flex w-fit cursor-pointer items-center gap-2 text-sm text-ink-muted">
            <input type="checkbox" className="h-4 w-4 accent-amber" checked={noDate} onChange={(e) => setNoDate(e.target.checked)} />
            No date — I don’t remember when I watched it
          </label>
          <p id="watched-on-hint" className="sr-only">Optional. Leave it as no date if you are not sure.</p>
        </div>
        <div className="space-y-1.5"><span className="text-sm text-ink-muted">Your rating</span><div><StarRating value={v.rating} onChange={(r) => setV({ ...v, rating: r })} size={28} showValue /></div></div>
        <Textarea label="Personal note" rows={4} value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} placeholder="Where did you watch it? Who with? What stayed with you?" maxLength={4000} />
        {err && <p className="text-sm text-notify">{err}</p>}
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button loading={busy}>{submitLabel}</Button></div>
      </form>
    </Modal>
  );
}
