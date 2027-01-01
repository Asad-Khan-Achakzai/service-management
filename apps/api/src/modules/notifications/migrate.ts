import { randomUUID } from 'node:crypto';
import type { Model } from 'mongoose';
import { notificationMeta, type PermissionKey } from '@vsp/shared';
import { runAsSystem } from '../../core/db/tenant-context';
import { isDuplicateKeyError } from '../../core/errors';
import { OutboxEvent } from '../../core/outbox/outbox.model';
import { Company, Notification, RefreshToken, Role } from '../access/models';
import { OfferAlert } from '../offers/offer-alert.model';
import { SchemaMigration } from '../ops/attendance-migrate';
import { Announcement, MigrationLock, NotificationPreference } from './models';
import { PushDelivery, PushDevice } from './push.models';

export const NOTIFICATION_MIGRATION_KEY = '2026-12-notification-system';
const LOCK_ID = 'notifications';
const LEASE_MS = 5 * 60_000;
const OUTBOX_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

const MODELS = [Notification, NotificationPreference, OutboxEvent, RefreshToken, OfferAlert, PushDevice, PushDelivery, Announcement] as unknown as Model<unknown>[];

/** Roles that could already open a service keep doing so through the new read permission. */
const SERVICE_READERS: PermissionKey[] = ['services.create', 'services.edit', 'services.cancel', 'services.review', 'services.discount', 'dispatch.assign'];

type StepReport = Record<string, unknown>;
interface Step {
  name: string;
  run: (apply: boolean) => Promise<StepReport>;
}

const normalise = (key: Record<string, unknown>) => JSON.stringify(Object.entries(key));

async function missingIndexes(model: Model<unknown>): Promise<Array<Record<string, unknown>>> {
  let existing: Array<{ key: Record<string, unknown>; unique?: boolean }> = [];
  try {
    existing = (await model.collection.indexes()) as typeof existing;
  } catch (err) {
    // NamespaceNotFound: the collection does not exist yet, so every index is missing.
    if ((err as { code?: number }).code !== 26) throw err;
  }
  const have = new Set(existing.map(index => normalise(index.key)));
  return model.schema.indexes().map(([key]) => key as Record<string, unknown>).filter(key => !have.has(normalise(key)));
}

async function eachCompany(run: () => Promise<void>): Promise<void> {
  for (const company of await Company.find({}).select('_id')) {
    await runAsSystem(company._id, 'migrate.notifications', run);
  }
}

const steps: Step[] = [
  {
    // Only adds indexes. `syncIndexes` would also drop ones created by hand.
    name: '01-indexes',
    run: async apply => {
      const missing: Record<string, string[]> = {};
      for (const model of MODELS) {
        const keys = await missingIndexes(model);
        if (keys.length) missing[model.collection.collectionName] = keys.map(normalise);
        if (apply && keys.length) await model.createIndexes();
      }
      return { missing };
    }
  },
  {
    // Without a category an existing item would disappear from every category filter.
    name: '02-notification-categories',
    run: async apply => {
      let updated = 0;
      await eachCompany(async () => {
        for (const type of await Notification.distinct('type', { category: null })) {
          const meta = notificationMeta(String(type));
          const filter = { type, category: null };
          updated += apply
            ? (await Notification.updateMany(filter, { $set: { category: meta.category, priority: meta.priority, inApp: true } })).modifiedCount
            : await Notification.countDocuments(filter);
        }
      });
      return { notifications: updated };
    }
  },
  {
    name: '03-outbox-retention',
    run: async apply => {
      const filter = { status: 'dispatched', deleteAt: null };
      const count = apply
        ? (await OutboxEvent.updateMany(filter, { $set: { deleteAt: new Date(Date.now() + OUTBOX_RETENTION_MS) } })).modifiedCount
        : await OutboxEvent.countDocuments(filter);
      return { events: count };
    }
  },
  {
    name: '04-service-read-permission',
    run: async apply => {
      let roles = 0;
      await eachCompany(async () => {
        const filter = { permissionKeys: { $in: SERVICE_READERS, $ne: 'services.view' } };
        roles += apply
          ? (await Role.updateMany(filter, { $addToSet: { permissionKeys: 'services.view' } })).modifiedCount
          : await Role.countDocuments(filter);
      });
      return { roles };
    }
  },
  {
    name: '05-announcement-permission',
    run: async apply => {
      let roles = 0;
      await eachCompany(async () => {
        const filter = { isOwnerRole: true, permissionKeys: { $ne: 'announcements.manage' } };
        roles += apply
          ? (await Role.updateMany(filter, { $addToSet: { permissionKeys: 'announcements.manage' } })).modifiedCount
          : await Role.countDocuments(filter);
      });
      return { roles };
    }
  }
];

async function withLock<T>(run: (renew: () => Promise<void>) => Promise<T>): Promise<T> {
  const owner = randomUUID();
  const lease = () => new Date(Date.now() + LEASE_MS);
  try {
    await MigrationLock.findOneAndUpdate({ _id: LOCK_ID, leaseUntil: { $lt: new Date() } }, { $set: { owner, leaseUntil: lease() } }, { upsert: true });
  } catch (err) {
    if (isDuplicateKeyError(err)) throw new Error('Another notification migration is running');
    throw err;
  }
  try {
    return await run(async () => {
      const held = await MigrationLock.updateOne({ _id: LOCK_ID, owner }, { $set: { leaseUntil: lease() } });
      if (!held.matchedCount) throw new Error('The migration lock was lost');
    });
  } finally {
    await MigrationLock.deleteOne({ _id: LOCK_ID, owner });
  }
}

export interface MigrationReport {
  mode: 'dry-run' | 'apply' | 'verify';
  steps: Record<string, StepReport>;
  complete: boolean;
}

/** Report what would change, without writing anything. */
export async function planNotificationMigration(): Promise<MigrationReport> {
  const report: Record<string, StepReport> = {};
  for (const step of steps) report[step.name] = await step.run(false);
  return { mode: 'dry-run', steps: report, complete: Boolean(await SchemaMigration.exists({ key: NOTIFICATION_MIGRATION_KEY })) };
}

/** Apply every step. Each one changes only what is still missing, so an interrupted run can be repeated. */
export async function applyNotificationMigration(): Promise<MigrationReport> {
  return withLock(async renew => {
    const report: Record<string, StepReport> = {};
    for (const step of steps) {
      await renew();
      report[step.name] = await step.run(true);
    }
    await SchemaMigration.updateOne({ key: NOTIFICATION_MIGRATION_KEY }, { $set: { appliedAt: new Date(), report } }, { upsert: true });
    return { mode: 'apply', steps: report, complete: true };
  });
}

/** Complete only when nothing is left to change and the completion record exists. */
export async function verifyNotificationMigration(): Promise<MigrationReport> {
  const plan = await planNotificationMigration();
  const pending = Object.values(plan.steps).some(step =>
    Object.values(step).some(value => (typeof value === 'number' ? value > 0 : Object.keys(value as object).length > 0))
  );
  return { mode: 'verify', steps: plan.steps, complete: plan.complete && !pending };
}
