'use client';
import Link from 'next/link';
import { PlayCircle } from 'lucide-react';
import { getApi } from '@/lib/api';
import { useAsync } from '@/lib/useAsync';
import { ContinueGrid } from '@/components/movies/ContinueWatching';
import { Button, EmptyState, ErrorState, ListSkeleton, PageHeader } from '@/components/ui';

export default function ContinueWatchingPage() {
  const { data, error, loading, reload } = useAsync(() => getApi().continueWatching(), []);
  return (
    <div>
      <PageHeader title="Continue Watching" subtitle="Series you're part-way through and movies you've started. Most recent first." />
      {error && <ErrorState message={error} onRetry={() => reload()} />}
      {loading ? <ListSkeleton rows={4} />
        : !data?.length ? <EmptyState icon={<PlayCircle className="h-7 w-7" />} title="Nothing in progress"
            body="Tick an episode on any series page, or tap “Start watching” on a movie, and it shows up here."
            action={<Link href="/watchlist"><Button variant="secondary">Open your watchlist</Button></Link>} />
        : <ContinueGrid items={data} onDone={() => reload(true)} />}
    </div>
  );
}
