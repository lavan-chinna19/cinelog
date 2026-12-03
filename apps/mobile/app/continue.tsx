import { RefreshControl } from 'react-native';
import { colors } from '@cinelog/shared';
import { api } from '@/lib/supabase';
import { useAsync } from '@/lib/hooks';
import { Loading } from '@/components/movies';
import { ContinueRow } from '@/components/episodes';
import { Empty, ErrorText, Screen, T } from '@/components/ui';

/** Series in progress (next episode) and movies marked Watching. Most recent first; caught-up series last. */
export default function ContinueWatching() {
  const { data, loading, error, refreshing, reload } = useAsync(() => api.continueWatching(), []);
  return (
    <Screen refresh={<RefreshControl tintColor={colors.amber} refreshing={refreshing} onRefresh={() => reload('refresh')} />}>
      <T v="muted">Series you're part-way through and movies you've started.</T>
      {error ? <ErrorText msg={error} onRetry={() => reload()} /> : null}
      {loading ? <Loading /> : !data?.length
        ? <Empty icon="play-circle-outline" title="Nothing in progress" body="Tick an episode on a series page, or tap “Start watching” on a movie." />
        : data.map((i) => <ContinueRow key={`${i.kind}:${i.movie.tmdb_id}`} item={i} onDone={() => reload('silent')} />)}
    </Screen>
  );
}
