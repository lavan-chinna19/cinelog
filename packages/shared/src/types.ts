export type Privacy = 'public' | 'friends' | 'private';
export type WatchlistStatus = 'want_to_watch' | 'currently_watching';
export type NotificationType =
  | 'friend_request' | 'friend_accepted' | 'message' | 'recommendation' | 'recommendation_added';

export interface Profile {
  id: string;
  username: string;
  display_name: string | null;
  bio: string | null;
  avatar_url: string | null;
  privacy: Privacy;
  show_diary: boolean;
  last_seen_at: string | null;
  created_at: string;
  /** Trial user who hasn't created an account yet (Supabase anonymous sign-in). */
  is_guest?: boolean;
}

export type ProfileLite = Pick<Profile, 'id' | 'username' | 'avatar_url'>;

export interface Movie {
  id: string;
  tmdb_id: number;
  /** 'movie' or 'tv' (series). (tmdb_id, media_type) is a title's identity: TMDB movie and TV ids collide. */
  media_type?: MediaType;
  title: string;
  release_date: string | null;
  poster_path: string | null;
  backdrop_path: string | null;
  overview: string | null;
  genres: string[];
  /** Movies: minutes. Series: typical episode length in minutes (when TMDB has it). */
  runtime: number | null;
  number_of_seasons?: number | null;
  number_of_episodes?: number | null;
}

export interface WatchlistEntry {
  id: string;
  user_id: string;
  movie_id: string;
  media_type?: MediaType;
  status: WatchlistStatus;
  recommended_by: string | null;
  recommendation_id: string | null;
  created_at: string;
  movie: Movie;
  recommender?: ProfileLite | null;
}

export interface DiaryEntry {
  id: string;
  user_id: string;
  movie_id: string;
  tmdb_id: number;
  media_type?: MediaType;
  title: string;
  poster_path: string | null;
  /** YYYY-MM-DD, or null when logged without a date ("No date"). */
  watched_on: string | null;
  rating: number | null;
  note: string | null;
  recommended_by: string | null;
  created_at: string;
  movie?: Pick<Movie, 'genres' | 'runtime' | 'release_date'> & Partial<Pick<Movie, 'media_type' | 'number_of_seasons' | 'number_of_episodes'>> | null;
  recommender?: ProfileLite | null;
}

export interface Friendship {
  id: string;
  requester_id: string;
  addressee_id: string;
  status: 'pending' | 'accepted';
  created_at: string;
  requester?: ProfileLite;
  addressee?: ProfileLite;
}

export interface ConversationSummary {
  conversation_id: string;
  other_id: string;
  other_username: string;
  other_avatar_url: string | null;
  other_last_seen_at: string | null;
  last_message_at: string;
  last_message_body: string | null;
  last_message_kind: 'text' | 'recommendation' | null;
  last_message_sender: string | null;
  unread_count: number;
}

export interface Recommendation {
  id: string;
  sender_id: string;
  recipient_id: string;
  movie_id: string;
  media_type?: MediaType;
  message: string | null;
  watchlist_id: string | null;
  accepted_at: string | null;
  created_at: string;
  movie: Movie;
  sender?: ProfileLite;
}

export interface Message {
  id: string;
  conversation_id: string;
  sender_id: string;
  kind: 'text' | 'recommendation';
  body: string | null;
  recommendation_id: string | null;
  created_at: string;
  recommendation?: Recommendation | null;
}

export interface AppNotification {
  id: string;
  user_id: string;
  actor_id: string | null;
  type: NotificationType;
  entity_id: string | null;
  data: Record<string, any>;
  read_at: string | null;
  created_at: string;
  actor?: ProfileLite | null;
}

export interface ProfileSummary {
  can_view_activity: boolean;
  friends_count: number;
  watched_count: number | null;
  watched_movies_count?: number | null;
  watched_series_count?: number | null;
  watchlist_count: number | null;
  favourite_genres: string[] | null;
  friendship: { id: string; status: 'pending' | 'accepted'; direction: 'incoming' | 'outgoing' } | null;
}

export type MediaType = 'movie' | 'tv';

/** TMDB search result, normalised. */
export interface TmdbMovie {
  tmdb_id: number;
  /** 'movie' or 'tv' (series). */
  media_type?: MediaType;
  /** TMDB community score, 0–10. */
  vote_average?: number | null;
  title: string;
  release_date: string | null;
  poster_path: string | null;
  backdrop_path: string | null;
  overview: string | null;
  genres: string[];
  runtime: number | null;
  /** Series only, when known (details calls; search results don't include it). */
  number_of_seasons?: number | null;
  number_of_episodes?: number | null;
}

/** Which kind of title a search covers. */
export type SearchKind = MediaType | 'all';

export interface Page<T> { items: T[]; page: number; hasMore: boolean }

export interface CastMember { id: number; name: string; character: string | null; profile_path: string | null }

export interface WatchProvider { provider_id: number; provider_name: string; logo_path: string | null }
/** One region's "where to watch" data (TMDB, powered by JustWatch). */
export interface WatchProviders {
  region: string;
  /** TMDB page that links out to the JustWatch offers. */
  link: string | null;
  stream: WatchProvider[];
  rent: WatchProvider[];
  buy: WatchProvider[];
  free: WatchProvider[];
}

export interface SeasonSummary {
  season_number: number;
  name: string;
  air_date: string | null;
  episode_count: number;
  poster_path: string | null;
}

export interface MovieDetails extends TmdbMovie {
  tagline: string | null;
  cast: CastMember[];
  directors: string[];
  /** Series only: "Returning Series", "Ended", "Canceled", "In Production"… (TMDB wording). */
  status?: string | null;
  creators?: string[];
  networks?: string[];
  seasons?: SeasonSummary[];
  last_air_date?: string | null;
  imdb_id: string | null;
  wikidata_id: string | null;
  providers: WatchProviders | null;
}

export interface BlogPost {
  id: string;
  author_id: string;
  tmdb_id: number;
  media_type: MediaType;
  title: string;
  poster_path: string | null;
  post_title: string;
  body: string;
  has_spoilers: boolean;
  created_at: string;
  updated_at: string;
  author?: ProfileLite | null;
}
