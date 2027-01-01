import type { NotificationDestination } from '@vsp/shared';
import { notificationMeta } from '@vsp/shared';
import type { PushMessage } from './push-provider';

/** Versioned names. Android fixes a channel's sound and importance when it is first created. */
export const CHANNEL = { work: 'vsp-work', general: 'vsp-general', incoming: 'vsp-incoming-service-v1' } as const;
export const OFFER_CATEGORY = 'vsp-offer';
export const OFFER_SOUND = 'incoming_service.wav';

const seconds = (until: Date, now: Date) => Math.max(1, Math.floor((until.getTime() - now.getTime()) / 1000));

export interface OrdinaryPush {
  token: string;
  notificationId: string;
  type: string;
  title: string;
  body: string;
  destination: NotificationDestination | null;
  unread: number;
  deadline: Date;
}

export function ordinaryMessage(push: OrdinaryPush, now: Date): PushMessage {
  const high = notificationMeta(push.type).priority !== 'normal';
  return {
    to: push.token,
    title: push.title,
    body: push.body,
    data: { v: 1, kind: 'notification', notificationId: push.notificationId, destination: push.destination },
    sound: 'default',
    priority: high ? 'high' : 'normal',
    channelId: high ? CHANNEL.work : CHANNEL.general,
    interruptionLevel: 'active',
    badge: push.unread,
    ttl: seconds(push.deadline, now),
    // A repeat of the same notification replaces the first copy where the platform allows it.
    collapseId: push.notificationId,
    tag: push.notificationId
  };
}

export function challengeMessage(token: string, nonce: string): PushMessage {
  return {
    to: token,
    title: 'Notifications are on',
    body: 'This phone can now receive VSP notifications.',
    data: { v: 1, kind: 'verify', nonce },
    sound: null,
    priority: 'high',
    channelId: CHANNEL.general,
    ttl: 600,
    collapseId: 'vsp-verify',
    tag: 'vsp-verify'
  };
}

export interface OfferPush {
  token: string;
  platform: 'ios' | 'android';
  assignmentId: string;
  seq: number;
  reference: string;
  category: string;
  expiresAt: Date;
  /** Android only: lets this phone report receipt without holding a login token. */
  receipt?: { deviceId: string; secret: string };
  test?: { nonce: string };
}

/**
 * Text that may appear on a locked phone: reference and service category only. The customer,
 * the location and the vehicle are shown in the app after the phone is unlocked.
 */
export function offerMessage(push: OfferPush, now: Date): PushMessage {
  const ttl = seconds(push.expiresAt, now);
  const data = {
    v: 1,
    kind: push.test ? 'offer_test' : 'offer',
    action: 'ring',
    assignmentId: push.assignmentId,
    seq: push.seq,
    reference: push.reference,
    category: push.category,
    expiresAt: push.expiresAt.getTime(),
    serverNow: now.getTime(),
    ...(push.test ? { nonce: push.test.nonce } : {})
  };
  if (push.platform === 'android') {
    // No title or body: Expo would then display it itself instead of passing it to the VSP service.
    return { to: push.token, priority: 'high', ttl, data: { ...data, ...(push.receipt ? { receiptDevice: push.receipt.deviceId, receiptSecret: push.receipt.secret } : {}) } };
  }
  return {
    to: push.token,
    title: push.test ? 'Test: incoming service' : 'Incoming service assignment',
    body: push.test ? 'Open this alert to confirm that you saw and heard it.' : `${push.reference} · ${push.category}. Open to accept or reject.`,
    data,
    sound: OFFER_SOUND,
    priority: 'high',
    interruptionLevel: 'time-sensitive',
    categoryId: OFFER_CATEGORY,
    collapseId: `offer-${push.assignmentId}`,
    ttl
  };
}

export function offerStopMessage(push: { token: string; platform: 'ios' | 'android'; assignmentId: string; seq: number; outcome: string }): PushMessage {
  const data = { v: 1, kind: 'offer', action: 'stop', assignmentId: push.assignmentId, seq: push.seq, outcome: push.outcome };
  if (push.platform === 'android') return { to: push.token, priority: 'high', ttl: 300, data };
  return {
    to: push.token,
    title: 'Offer no longer available',
    body: 'You do not need to do anything.',
    data,
    sound: null,
    priority: 'high',
    interruptionLevel: 'passive',
    collapseId: `offer-${push.assignmentId}`,
    ttl: 300
  };
}
