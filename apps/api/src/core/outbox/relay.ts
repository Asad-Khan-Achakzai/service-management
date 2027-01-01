import { randomUUID } from 'node:crypto';
import { config } from '../../config/env';
import { logger } from '../logger';
import { hub, type RealtimeEvent } from '../realtime/hub';
import { OutboxEvent, type OutboxDoc } from './outbox.model';

/**
 * Durable consumer for an outbox event type. Runs at least once, so it must be
 * idempotent by a key derived from the event (plan section 16).
 */
export type DurableConsumer = (event: OutboxDoc & { _id: unknown }) => Promise<void>;

const durableConsumers = new Map<string, DurableConsumer[]>();
/** Types whose raw payload must not reach browsers. Their consumer publishes its own hint after commit. */
const internalTypes = new Set<string>();
/** Types left in the outbox while a prerequisite (the notification migration) is missing. */
let pausedTypes: string[] = [];

export function registerDurableConsumer(type: string, consumer: DurableConsumer, options: { internal?: boolean } = {}): void {
  const list = durableConsumers.get(type) ?? [];
  list.push(consumer);
  durableConsumers.set(type, list);
  if (options.internal) internalTypes.add(type);
}

export function pauseOutboxTypes(types: string[]): void {
  pausedTypes = [...types];
}

const WORKER_ID = `relay-${process.pid}-${randomUUID().slice(0, 8)}`;
export const OUTBOX_MAX_ATTEMPTS = 10;
const LEASE_MS = 60_000;
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const BACKOFF_MS = [1_000, 5_000, 30_000, 120_000, 600_000, 1_800_000, 3_600_000];

function backoff(attempts: number): number {
  return BACKOFF_MS[Math.min(attempts, BACKOFF_MS.length) - 1] ?? BACKOFF_MS[0]!;
}

async function dispatchOne(doc: OutboxDoc & { _id: unknown }): Promise<void> {
  // Consumers commit first. A browser told to refetch must find the new data.
  for (const consumer of durableConsumers.get(doc.type) ?? []) {
    await consumer(doc);
  }
  if (internalTypes.has(doc.type)) return;
  const event: RealtimeEvent = {
    id: String(doc._id),
    companyId: String(doc.companyId),
    type: doc.type,
    payload: doc.payload,
    audience: doc.audience
  };
  hub.publish(event);
}

/**
 * Claim and dispatch one due event (or one whose processing lease expired). Returns true
 * if an event was processed. The lock token fences a slow worker: once its lease is taken
 * over, it can no longer change the event's state.
 */
export async function relayOnce(): Promise<boolean> {
  const now = new Date();
  const lock = `${WORKER_ID}:${randomUUID()}`;

  const claimed = await OutboxEvent.findOneAndUpdate(
    {
      status: 'pending',
      ...(pausedTypes.length ? { type: { $nin: pausedTypes } } : {}),
      $and: [
        { $or: [{ lockedUntil: null }, { lockedUntil: { $lt: now } }] },
        { $or: [{ nextAttemptAt: null }, { nextAttemptAt: { $lte: now } }] }
      ]
    },
    { $set: { lockedBy: lock, lockedUntil: new Date(now.getTime() + LEASE_MS) }, $inc: { attempts: 1 } },
    { sort: { _id: 1 }, new: true }
  );

  if (!claimed) return false;

  try {
    await dispatchOne(claimed as OutboxDoc & { _id: unknown });
    const done = new Date();
    await OutboxEvent.updateOne(
      { _id: claimed._id, lockedBy: lock },
      { $set: { status: 'dispatched', dispatchedAt: done, deleteAt: new Date(done.getTime() + RETENTION_MS), lockedBy: null, lockedUntil: null, lastError: null } }
    );
  } catch (err) {
    const dead = claimed.attempts >= OUTBOX_MAX_ATTEMPTS;
    logger.error({ err, outboxId: String(claimed._id), type: claimed.type, attempts: claimed.attempts, dead }, 'outbox dispatch failed');
    await OutboxEvent.updateOne(
      { _id: claimed._id, lockedBy: lock },
      {
        $set: {
          status: dead ? 'dead' : 'pending',
          lastError: (err instanceof Error ? err.message : String(err)).slice(0, 500),
          nextAttemptAt: dead ? null : new Date(Date.now() + backoff(claimed.attempts)),
          lockedBy: null,
          lockedUntil: null
        }
      }
    );
  }
  return true;
}

/** Drain all currently due events (used by tests). */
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
let running = false;

export function startOutboxRelay(): void {
  if (timer) return;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      // Drain quickly on each tick so bursts are not delayed a full interval.
      let guard = 0;
      while ((await relayOnce()) && guard++ < 200) {
        /* keep draining */
      }
    } catch (err) {
      logger.error({ err }, 'outbox relay tick failed');
    } finally {
      running = false;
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
