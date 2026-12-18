import { randomUUID } from 'node:crypto';
import { config } from '../../config/env';
import { logger } from '../logger';
import { hub, type RealtimeEvent } from '../realtime/hub';
import { OutboxEvent, type OutboxDoc } from './outbox.model';

/**
 * Durable consumer for an outbox event type. Runs at least once, so it must be
 * idempotent by a key derived from the event id (plan section 16). Examples (later
 * phases): writing in-app notifications, enqueuing follow-up jobs.
 */
export type DurableConsumer = (event: OutboxDoc & { _id: unknown }) => Promise<void>;

const durableConsumers = new Map<string, DurableConsumer[]>();

export function registerDurableConsumer(type: string, consumer: DurableConsumer): void {
  const list = durableConsumers.get(type) ?? [];
  list.push(consumer);
  durableConsumers.set(type, list);
}

const WORKER_ID = `relay-${process.pid}-${randomUUID().slice(0, 8)}`;

async function dispatchOne(doc: OutboxDoc & { _id: unknown }): Promise<void> {
  // Broadcast to connected SSE clients (best effort).
  const event: RealtimeEvent = {
    id: String(doc._id),
    companyId: String(doc.companyId),
    type: doc.type,
    payload: doc.payload,
    audience: doc.audience
  };
  hub.publish(event);

  // Run durable consumers (idempotent).
  for (const consumer of durableConsumers.get(doc.type) ?? []) {
    await consumer(doc);
  }
}

/**
 * Claim and dispatch one pending event (or one whose processing lease expired). Returns
 * true if an event was processed. Exposed for tests and used by the polling loop.
 */
export async function relayOnce(): Promise<boolean> {
  const now = new Date();
  const leaseUntil = new Date(now.getTime() + config.outboxPollMs * 10);

  const claimed = await OutboxEvent.findOneAndUpdate(
    {
      status: 'pending',
      $or: [{ lockedUntil: null }, { lockedUntil: { $lt: now } }]
    },
    { $set: { lockedBy: WORKER_ID, lockedUntil: leaseUntil }, $inc: { attempts: 1 } },
    { sort: { _id: 1 }, new: true }
  );

  if (!claimed) return false;

  try {
    await dispatchOne(claimed as OutboxDoc & { _id: unknown });
    await OutboxEvent.updateOne(
      { _id: claimed._id },
      { $set: { status: 'dispatched', dispatchedAt: new Date(), lockedBy: null, lockedUntil: null } }
    );
  } catch (err) {
    // Leave pending; the lease will expire and another claim will retry.
    logger.error({ err, outboxId: String(claimed._id), type: claimed.type }, 'outbox dispatch failed');
    await OutboxEvent.updateOne({ _id: claimed._id }, { $set: { lockedBy: null, lockedUntil: now } });
  }
  return true;
}

/** Drain all currently pending events (used by tests). */
export async function drainOutbox(max = 1000): Promise<number> {
  let processed = 0;
  while (processed < max) {
    const did = await relayOnce();
    if (!did) break;
    processed++;
  }
  return processed;
}

let timer: NodeJS.Timeout | null = null;

export function startOutboxRelay(): void {
  if (timer) return;
  const tick = async () => {
    try {
      // Drain quickly on each tick so bursts are not delayed a full interval.
      let guard = 0;
      while ((await relayOnce()) && guard++ < 200) {
        /* keep draining */
      }
    } catch (err) {
      logger.error({ err }, 'outbox relay tick failed');
    }
  };
  timer = setInterval(() => void tick(), config.outboxPollMs);
  logger.info('outbox relay started');
}

export function stopOutboxRelay(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
