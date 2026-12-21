import type { ClientSession, Types } from 'mongoose';
import { OutboxEvent, type OutboxDoc } from './outbox.model';

export interface OutboxInput {
  companyId: Types.ObjectId;
  type: string;
  entity?: { type: string; id: string };
  payload?: unknown;
  audience?: { permission?: string; userIds?: string[] };
}

/**
 * Append events to the outbox inside a business transaction (plan section 16). If the
 * transaction aborts the events do not exist; if it commits they cannot be lost. The
 * relay delivers them after commit.
 */
export async function writeOutbox(session: ClientSession, events: OutboxInput[]): Promise<void> {
  if (events.length === 0) return;
  const docs: Partial<OutboxDoc>[] = events.map(e => ({
    companyId: e.companyId,
    type: e.type,
    entity: e.entity,
    payload: e.payload,
    audience: e.audience,
    status: 'pending',
    lockedBy: null,
    lockedUntil: null,
    attempts: 0,
    dispatchedAt: null,
    createdAt: new Date()
  }));
  await OutboxEvent.create(docs as any, { session, ordered: true });
}
