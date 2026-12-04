import type { LocalizedText } from '@gp/db/catalog';

export interface ProfileAchievement {
  gameId: string;
  gameSlug: string;
  gameTitle: LocalizedText;
  id: string;
  name: LocalizedText;
  description: LocalizedText | null;
  xp: number;
  icon: string | null;
  target: number | null;
  progress: number;
  unlocked: boolean;
  unlockedAt: string | null;
}

export interface ProfileFavorite {
  gameId: string;
  slug: string;
  title: LocalizedText;
  shortTitle: LocalizedText | null;
  coverUrl: string;
  categoryId: string;
  categoryName: LocalizedText;
  playerCount: number;
  rating: number;
  badge: 'hot' | 'new' | '2p' | null;
  savedAt: string;
}

export interface ProfileRecentPlay {
  sessionId: string;
  gameId: string;
  slug: string;
  title: LocalizedText;
  coverUrl: string;
  startedAt: string;
  lastHeartbeatAt: string;
  endedAt: string | null;
  durationSeconds: number;
}

export interface PlayerProfileData {
  user: {
    id: string;
    name: string;
    username: string;
    email: string;
    image: string | null;
    role: string;
    createdAt: string;
  };
  level: number;
  xp: number;
  nextLevelXp: number;
  stats: {
    gamesPlayed: number;
    achievementsUnlocked: number;
    achievementsTotal: number;
    playHours: number;
  };
  achievements: ProfileAchievement[];
  favorites: ProfileFavorite[];
  recentPlays: ProfileRecentPlay[];
}
