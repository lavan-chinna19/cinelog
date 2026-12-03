'use client';
import { useParams } from 'next/navigation';
import { TitleDetail, TitleNotFound } from '@/components/movies/TitleDetail';

export default function SeriesPage() {
  const { id } = useParams<{ id: string }>();
  const tmdbId = Number(id);
  if (!Number.isInteger(tmdbId) || tmdbId <= 0) return <TitleNotFound mediaType="tv" />;
  return <TitleDetail key={`tv:${tmdbId}`} tmdbId={tmdbId} mediaType="tv" />;
}
