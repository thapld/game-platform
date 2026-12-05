import { gameDisplayMode } from '@gp/db/catalog';
import { STUDIO_AGREEMENT_VERSION } from '@gp/db/studio-agreement';
import { z } from 'zod';

export const slug = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
export const entityId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/);
export const studioInput = z.strictObject({
  name: z.string().trim().min(1).max(100),
  agreementVersion: z.literal(STUDIO_AGREEMENT_VERSION),
});
const localized = (max: number) => z.strictObject({
  en: z.string().trim().min(1).max(max),
  vi: z.string().trim().min(1).max(max),
});
const origin = z.string().max(300).refine((value) => {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && value === url.origin && !/[;,']/u.test(value);
  } catch {
    return false;
  }
}, 'Use a canonical HTTP(S) origin without a path');
const unique = <T>(values: T[]) => new Set(values).size === values.length;
const coverUrl = z.string().trim().max(2000).refine((value) => {
  if (value === '' || /^\/(?!\/)[a-zA-Z0-9_./-]+$/.test(value)) return true;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}, 'Use a site-relative path or HTTP(S) image URL');
const achievements = z.array(z.strictObject({
  id: entityId, name: localized(120), xp: z.number().int().min(10).max(500),
})).max(100).refine((items) => unique(items.map(({ id }) => id)), 'Achievement IDs must be unique');
const leaderboards = z.array(z.strictObject({
  id: entityId, name: localized(120), min: z.number().int(), max: z.number().int(), sort: z.enum(['asc', 'desc']),
}).refine(({ min, max }) => min < max, 'Leaderboard minimum must be less than maximum'))
  .max(100).refine((items) => unique(items.map(({ id }) => id)), 'Leaderboard IDs must be unique');

export const gameMetadata = z.strictObject({
  title: localized(120),
  shortTitle: localized(80).nullable().default(null),
  description: localized(5000),
  categoryId: entityId,
  coverUrl,
  tags: z.array(localized(60)).max(30).default([]),
  controls: z.array(z.strictObject({
    keys: z.string().trim().min(1).max(80), label: localized(120), mobile: z.boolean().default(false),
  })).max(50).default([]),
  backendOrigins: z.array(origin).max(100).refine(unique, 'Backend origins must be unique').default([]),
  achievements: achievements.default([]),
  leaderboards: leaderboards.default([]),
});
export const gameInput = gameMetadata.extend({ slug });
export type GameMetadata = z.infer<typeof gameMetadata>;

export const buildVersion = z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,79}$/);

export const gameSettingsInput = z.strictObject({
  displayMode: z.enum(gameDisplayMode.enumValues).optional(),
  prerollEnabled: z.boolean().optional(),
  rewardedEnabled: z.boolean().optional(),
}).refine(
  (value) => value.displayMode !== undefined || value.prerollEnabled !== undefined || value.rewardedEnabled !== undefined,
  'Provide at least one playback setting to update',
);
export type GameSettingsInput = z.infer<typeof gameSettingsInput>;
