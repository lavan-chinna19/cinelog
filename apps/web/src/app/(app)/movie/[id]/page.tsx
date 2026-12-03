'use client';
import { useParams } from 'next/navigation';
import { TitleDetail, TitleNotFound } from '@/components/movies/TitleDetail';

export default function MoviePage() {
  const { id } = useParams<{ id: string }>();
  const tmdbId = Number(id);
  if (!Number.isInteger(tmdbId) || tmdbId <= 0) return <TitleNotFound />;
  return <TitleDetail key={tmdbId} tmdbId={tmdbId} mediaType="movie" />;
}
