import type { ClientSession } from 'mongoose';
import { NOTIFICATION_CATEGORIES, mergePreferences, type NotificationPreferences } from '@vsp/shared';
import { z } from 'zod';
import { withTransaction } from '../../core/db/transaction';
import { isDuplicateKeyError } from '../../core/errors';
import { NotificationPreference } from './models';

const channel = z.object({ inApp: z.boolean().optional(), push: z.boolean().optional() }).strict();
const minute = z.number().int().min(0).max(1439);

function validZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export const preferencePatch = z
  .object({
    pushEnabled: z.boolean().optional(),
    categories: z
      .object(Object.fromEntries(NOTIFICATION_CATEGORIES.map(key => [key, channel.optional()])))
      .strict()
      .optional(),
    quietHours: z.object({ enabled: z.boolean().optional(), startMinutes: minute.optional(), endMinutes: minute.optional() }).strict().optional(),
    timezone: z.string().max(60).refine(validZone, 'Unknown timezone').nullable().optional()
  })
  .strict();
export type PreferencePatch = z.infer<typeof preferencePatch>;

export async function loadPreferences(userIds: string[], session: ClientSession | null = null): Promise<Map<string, NotificationPreferences>> {
  const rows = await NotificationPreference.find({ userId: { $in: userIds } }).session(session).lean();
  const stored = new Map(rows.map(row => [row.userId, row]));
  return new Map(userIds.map(id => [id, mergePreferences(stored.get(id))]));
}

export async function getPreferences(userId: string): Promise<NotificationPreferences> {
  return (await loadPreferences([userId])).get(userId)!;
}

export async function updatePreferences(userId: string, patch: PreferencePatch): Promise<NotificationPreferences> {
  const run = () =>
    withTransaction(async session => {
      const current = (await loadPreferences([userId], session)).get(userId)!;
      const categories = { ...current.categories };
      for (const key of NOTIFICATION_CATEGORIES) {
        const change = (patch.categories as Record<string, { inApp?: boolean; push?: boolean } | undefined> | undefined)?.[key];
        if (change) categories[key] = { inApp: change.inApp ?? categories[key].inApp, push: change.push ?? categories[key].push };
      }
      const next: NotificationPreferences = {
        pushEnabled: patch.pushEnabled ?? current.pushEnabled,
        categories,
        quietHours: { ...current.quietHours, ...patch.quietHours },
        timezone: patch.timezone === undefined ? current.timezone : patch.timezone
      };
      await NotificationPreference.updateOne({ userId }, { $set: next }, { upsert: true, session });
      return next;
    });
  try {
    return await run();
  } catch (err) {
    // Two first-time saves can race on the unique row. The second run finds it and updates it.
    if (!isDuplicateKeyError(err)) throw err;
    return run();
  }
}
