import { randomBytes } from 'node:crypto';
import type { ClientSession, Types } from 'mongoose';
import { AssignmentState } from '@vsp/shared';
import { requireTenantContext } from '../../core/db/tenant-context';
import { writeOutbox } from '../../core/outbox/outbox';
import { settleSubject } from '../notifications/consumer';
import { publishNotification } from '../notifications/publish';
import { assignerOrDispatchers, driverUserId } from '../notifications/recipients';
import { registerRelevance } from '../notifications/relevance';
import { ServiceAssignment, type AssignmentDoc } from '../ops/models';
import { OfferAlert, type OfferCloseReason } from './offer-alert.model';

const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export const offerSubject = (assignmentId: unknown): string => `offer:${String(assignmentId)}`;

registerRelevance(['dispatch.offered', 'dispatch.no_response', 'dispatch.unreachable'], async (subject, session) => {
  const id = subject.subjectKey?.startsWith('offer:') ? subject.subjectKey.slice(6) : null;
  if (!id) return false;
  const open = await ServiceAssignment.exists({ _id: id, state: AssignmentState.Offered, expiresAt: { $gt: new Date() } }).session(session);
  return Boolean(open);
});

export interface OfferFacts {
  assignmentId: Types.ObjectId;
  serviceId: Types.ObjectId;
  driverId: Types.ObjectId;
  userId: string | null;
  reference: string;
  offeredAt: Date;
  expiresAt: Date;
}

/** Refresh open dispatch screens after commit. Carries identifiers only. */
async function hintDispatchers(session: ClientSession, serviceId: unknown, assignmentId: unknown): Promise<void> {
  await writeOutbox(session, [
    { companyId: requireTenantContext().companyId, type: 'offer.changed', payload: { serviceId: String(serviceId), assignmentId: String(assignmentId) }, audience: { permission: 'dispatch.assign' } }
  ]);
}

/** Start alerting for a new offer, inside the transaction that creates the assignment. */
export async function openOfferAlert(session: ClientSession, offer: OfferFacts): Promise<void> {
  await OfferAlert.create(
    [
      {
        companyId: requireTenantContext().companyId,
        assignmentId: offer.assignmentId,
        serviceId: offer.serviceId,
        driverId: offer.driverId,
        userId: offer.userId,
        state: 'active',
        seed: randomBytes(32).toString('hex'),
        offeredAt: offer.offeredAt,
        expiresAt: offer.expiresAt,
        nextActionAt: offer.offeredAt
      }
    ] as any,
    { session, ordered: true }
  );
  await hintDispatchers(session, offer.serviceId, offer.assignmentId);
  if (!offer.userId) return;
  await publishNotification(session, {
    type: 'dispatch.offered',
    dedupKey: `offer:${String(offer.assignmentId)}:offered`,
    userIds: [offer.userId],
    title: 'New service offer',
    body: `${offer.reference} is waiting for your response`,
    destination: { kind: 'offer', id: String(offer.assignmentId) },
    subjectKey: offerSubject(offer.assignmentId)
  });
}

/**
 * End an offer's alert in the transaction that ended the offer. Raising `seq` here means a
 * round already on its way to the phone is older than the stop message that follows it.
 */
export async function closeOfferAlert(session: ClientSession, assignmentId: Types.ObjectId, reason: OfferCloseReason, answeredDeviceId: string | null = null): Promise<void> {
  const now = new Date();
  const alert = await OfferAlert.findOneAndUpdate(
    { companyId: requireTenantContext().companyId, assignmentId, state: 'active' },
    {
      $set: { state: 'closing', closeReason: reason, closedAt: now, answeredDeviceId, nextActionAt: now, deleteAt: new Date(now.getTime() + RETENTION_MS) },
      $inc: { seq: 1 }
    },
    { session }
  );
  if (alert) await hintDispatchers(session, alert.serviceId, assignmentId);
  await settleSubject(session, offerSubject(assignmentId));
}

const OUTCOME = {
  accepted: { type: 'dispatch.accepted', title: 'Offer accepted', text: 'was accepted by' },
  rejected: { type: 'dispatch.rejected', title: 'Offer rejected', text: 'was rejected by' },
  expired: { type: 'dispatch.expired', title: 'Offer expired', text: 'was not answered in time by' },
  driver_unavailable: { type: 'dispatch.expired', title: 'Offer withdrawn', text: 'was withdrawn because the account was disabled for' }
} as const;

/** Tell the dispatcher how an offer ended. */
export async function publishOfferOutcome(
  session: ClientSession,
  assignment: AssignmentDoc & { _id: unknown },
  outcome: keyof typeof OUTCOME,
  facts: { reference: string; driverName: string; reason?: string | null; actorId?: string | null }
): Promise<void> {
  const text = OUTCOME[outcome];
  await publishNotification(session, {
    type: text.type,
    dedupKey: `offer:${String(assignment._id)}:${outcome}`,
    userIds: await assignerOrDispatchers(session, assignment.assignedBy),
    actorId: facts.actorId,
    title: text.title,
    body: `${facts.reference} ${text.text} ${facts.driverName}${facts.reason ? `: ${facts.reason}` : ''}`,
    destination: outcome === 'accepted' ? { kind: 'service', id: String(assignment.serviceId) } : { kind: 'dispatch', id: String(assignment.serviceId) }
  });
}

/** Tell a driver that work they held was moved or cancelled. */
export async function publishDriverLoss(
  session: ClientSession,
  assignment: AssignmentDoc & { _id: unknown },
  kind: 'reassigned' | 'cancelled',
  reference: string,
  actorId: string
): Promise<void> {
  await publishNotification(session, {
    type: kind === 'cancelled' ? 'service.cancelled' : 'service.assignment_changed',
    dedupKey: `assignment:${String(assignment._id)}:${kind}`,
    userIds: await driverUserId(session, assignment.driverId),
    actorId,
    title: kind === 'cancelled' ? 'Service cancelled' : 'Service moved to another driver',
    body: kind === 'cancelled' ? `${reference} was cancelled. Do not travel to it.` : `${reference} is no longer assigned to you.`,
    destination: { kind: 'driver_home' }
  });
}
