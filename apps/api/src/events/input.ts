import { analyticsEventTypes, isValidUtcDate } from '@gp/db/events';
import { z } from 'zod';

export const entityId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/);
export const eventTypeSchema = z.enum(analyticsEventTypes);

const metadataValue = z.union([z.string().max(256), z.number().finite(), z.boolean(), z.null()]);

export const singleEventInput = z.strictObject({
  gameId: entityId,
  eventType: eventTypeSchema,
  ref: z.string().trim().max(128).optional(),
  sessionId: z.string().trim().min(1).max(128).optional(),
  occurredAt: z.coerce.date().refine((value) => !Number.isNaN(value.getTime()), 'Invalid timestamp').optional(),
  metadata: z.record(z.string().min(1).max(64), metadataValue).optional(),
});

export type SingleEventInput = z.infer<typeof singleEventInput>;

export const eventBatchInput = z.union([
  singleEventInput,
  z.array(singleEventInput).min(1).max(100),
  z.strictObject({ events: z.array(singleEventInput).min(1).max(100) }),
]);

export const eventQueryInput = z.strictObject({
  ref: z.string().trim().max(128).optional(),
});

export const analyticsQueryInput = z.strictObject({
  from: z.string().refine(isValidUtcDate, 'Invalid from date').optional(),
  to: z.string().refine(isValidUtcDate, 'Invalid to date').optional(),
  days: z.coerce.number().int().min(1).max(365).default(30),
  gameId: entityId.optional(),
});

export const revenueImportJsonInput = z.strictObject({
  filename: z.string().trim().min(1).max(255).optional(),
  csv: z.string().min(1).max(1_048_576),
});
