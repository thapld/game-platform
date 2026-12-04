import type { BuildCheck, RuntimeCheck } from '@gp/db/studio';

export interface QueueBuild {
  id: string;
  gameId: string;
  title: { en: string; vi: string };
  coverUrl: string;
  studioName: string;
  version: string;
  size: number;
  checks: BuildCheck[];
  runtimeChecks: RuntimeCheck[];
  reviewNotes: string | null;
  createdAt: string;
}

export interface StudioApplication {
  id: string;
  name: string;
}

export const runtimeChecks = ['init', 'loadingStop', 'gameplayStart'] as const;
export const staticChecks = ['size', 'archive', 'index', 'sdk', 'links', 'ads'] as const;
