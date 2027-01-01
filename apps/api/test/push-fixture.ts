import request from 'supertest';
import { config } from '../src/config/env';
import { setPushTransport, type PushMessage, type ReceiptResult, type SendResult } from '../src/modules/notifications/push-provider';
import { app, expectStatus, PASSWORD, unique } from './dispatch-fixture';

/** Stands in for the Expo service. It records what would be sent; it proves nothing about real phones. */
export function fakeExpo() {
  const sent: PushMessage[] = [];
  const receipts = new Map<string, ReceiptResult>();
  let next = 0;
  let answer: (message: PushMessage) => SendResult = () => ({ kind: 'accepted', ticketId: `ticket-${(next += 1)}` });
  setPushTransport({
    send: async messages => {
      sent.push(...messages);
      return messages.map(message => answer(message));
    },
    receipts: async ids => new Map(ids.filter(id => receipts.has(id)).map(id => [id, receipts.get(id)!]))
  });
  return {
    sent,
    receipts,
    accept: () => (answer = () => ({ kind: 'accepted', ticketId: `ticket-${(next += 1)}` })),
    reply: (result: SendResult | ((message: PushMessage) => SendResult)) => (answer = typeof result === 'function' ? result : () => result),
    to: (token: string, kind?: string) => sent.filter(message => message.to === token && (!kind || message.data?.kind === kind)),
    clear: () => sent.splice(0)
  };
}
export type FakeExpo = ReturnType<typeof fakeExpo>;

export function pushOn(alerts = true): void {
  config.pushEnabled = true;
  config.offerAlertsEnabled = alerts;
}
export function pushOff(): void {
  config.pushEnabled = false;
  config.offerAlertsEnabled = false;
  setPushTransport(null);
}

export const newToken = () => `ExponentPushToken[${unique('tok').replace(/[^A-Za-z0-9]/g, '')}]`;
export const GOOD = { notifications: 'granted', incomingChannel: 'ok', fullScreen: 'granted', timeSensitive: 'not_applicable' } as const;

export async function phoneLogin(email: string, deviceId = unique('phone')) {
  const res = await request(app).post('/api/v1/auth/token').send({ email, password: PASSWORD, deviceId });
  expectStatus(res, 200);
  const { accessToken, refreshToken } = res.body.data as { accessToken: string; refreshToken: string };
  const call = (method: 'get' | 'post' | 'patch' | 'delete', path: string, body?: object, token = accessToken) => {
    const pending = request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${token}`);
    return body ? pending.send(body) : pending;
  };
  return { deviceId, accessToken, refreshToken, call };
}
export type Phone = Awaited<ReturnType<typeof phoneLogin>>;

export const register = (phone: Phone, token: string, platform: 'ios' | 'android' = 'android', capabilities: object = GOOD) =>
  phone.call('post', '/push/devices', { expoPushToken: token, platform, deviceName: 'Test phone', capabilities });

export const nonceFor = (expo: FakeExpo, token: string, kind = 'verify') => String(expo.to(token, kind).at(-1)?.data?.nonce);

/** Register, answer the challenge and confirm the test alert, as the mobile app does. */
export async function readyPhone(expo: FakeExpo, email: string, platform: 'ios' | 'android' = 'android') {
  const phone = await phoneLogin(email);
  const token = newToken();
  expectStatus(await register(phone, token, platform), 200);
  const confirmed = await phone.call('post', '/push/devices/confirm', { nonce: nonceFor(expo, token) });
  expectStatus(confirmed, 200);
  expectStatus(await phone.call('post', '/push/test'), 200);
  expectStatus(await phone.call('post', '/push/test/confirm', { nonce: nonceFor(expo, token, 'offer_test') }), 200);
  expo.clear();
  return { ...phone, token, id: confirmed.body.data.id as string };
}
