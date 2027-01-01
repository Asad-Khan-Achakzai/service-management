import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runAsSystem } from '../src/core/db/tenant-context';
import { withTransaction } from '../src/core/db/transaction';
import { drainOutbox } from '../src/core/outbox/relay';
import { OutboxEvent } from '../src/core/outbox/outbox.model';
import { Company, Notification, RefreshToken } from '../src/modules/access/models';
import { deliverNotification, settleSubject } from '../src/modules/notifications/consumer';
import { publishNotification, type PublishInput } from '../src/modules/notifications/publish';
import { checkReceipts, dispatchPushes } from '../src/modules/notifications/push-dispatcher';
import { expoTransport } from '../src/modules/notifications/push-provider';
import { PushDelivery, PushDevice } from '../src/modules/notifications/push.models';
import { app, expectStatus, inbox, newCompany, newDriver, type TestCompany } from './dispatch-fixture';
import { fakeExpo, newToken, nonceFor, phoneLogin, pushOff, pushOn, readyPhone, register, type FakeExpo } from './push-fixture';

let expo: FakeExpo;
beforeEach(() => {
  expo = fakeExpo();
  pushOn();
});
afterEach(() => {
  vi.useRealTimers();
  pushOff();
});

const within = <T>(company: TestCompany, fn: () => Promise<T>) => runAsSystem(company.companyId, 'test', fn);
const publish = async (company: TestCompany, userIds: string[], input: Partial<PublishInput> = {}) => {
  await within(company, () =>
    withTransaction(session => publishNotification(session, { type: 'expense.approved', dedupKey: `e:${Math.random()}`, userIds, title: 'Expense approved', body: 'Fuel', destination: { kind: 'expense' }, ...input }))
  );
  await drainOutbox();
};
const due = () => PushDelivery.updateMany({ nextAttemptAt: { $ne: null } }, { $set: { nextAttemptAt: new Date(Date.now() - 1000) } });

describe('phone ownership', () => {
  it('activates a phone only after its challenge and refuses browser sessions and forged claims', async () => {
    const company = await newCompany('pusha');
    const driver = await newDriver(company, 'Sami');
    expect((await driver.agent.post('/api/v1/push/devices').send({ expoPushToken: newToken(), platform: 'ios', capabilities: { notifications: 'granted' } })).status).toBe(403);

    const phone = await phoneLogin(driver.email, 'shared-device-id');
    const token = newToken();
    expect((await register(phone, 'ExponentPushToken[x]')).status).toBe(400);
    const pending = await register(phone, token);
    expect(pending.body.data).toMatchObject({ status: 'pending', verifying: true });
    expect(JSON.stringify(pending.body)).not.toContain(token);
    await publish(company, [driver.userId]);
    expect(await PushDelivery.countDocuments({})).toBe(0);
    expect((await phone.call('post', '/push/devices/confirm', { nonce: 'x'.repeat(32) })).status).toBe(422);

    // Another account using the same client-supplied device id gets only its own pending row.
    const owner = await phoneLogin(`owner@${company.slug}.test`, 'shared-device-id');
    await register(owner, token);
    expect((await owner.call('post', '/push/devices/confirm', { nonce: 'y'.repeat(32) })).status).toBe(422);

    expo.clear();
    await PushDevice.updateOne({ userId: driver.userId }, { $set: { challengeSentAt: null } });
    await register(phone, token);
    expectStatus(await phone.call('post', '/push/devices/confirm', { nonce: nonceFor(expo, token) }), 200);
    expect(await PushDevice.findOne({ userId: driver.userId })).toMatchObject({ status: 'active', pendingToken: null });
    expect(await PushDevice.findOne({ userId: company.ownerId })).toMatchObject({ status: 'pending' });
  });

  it('gives a shared phone to the newest sign-in, even when confirmations race or arrive late', async () => {
    const company = await newCompany('pushb');
    const older = await newDriver(company, 'Sami');
    const newer = await newDriver(company, 'Omar');
    const token = newToken();
    const first = await phoneLogin(older.email);
    await register(first, token);
    const firstNonce = nonceFor(expo, token);
    const second = await phoneLogin(newer.email);
    await register(second, token);
    const secondNonce = nonceFor(expo, token);
    await Promise.all([first.call('post', '/push/devices/confirm', { nonce: firstNonce }), second.call('post', '/push/devices/confirm', { nonce: secondNonce })]);
    const active = await PushDevice.find({ status: 'active' });
    expect(active).toHaveLength(1);
    expect(active[0]!.userId).toBe(newer.userId);
    // The older account tries again after the switch.
    await PushDevice.updateOne({ userId: older.userId }, { $set: { challengeSentAt: null } });
    await register(first, token);
    expect((await first.call('post', '/push/devices/confirm', { nonce: nonceFor(expo, token) })).status).toBe(409);
    expect((await PushDevice.findOne({ status: 'active' }))!.userId).toBe(newer.userId);
  });

  it('keeps the old token working until a rotated token is confirmed', async () => {
    const company = await newCompany('pushc');
    const driver = await newDriver(company, 'Sami');
    const phone = await readyPhone(expo, driver.email);
    const rotated = newToken();
    await register(phone, rotated);
    await publish(company, [driver.userId]);
    await dispatchPushes();
    expect(expo.to(phone.token, 'notification')).toHaveLength(1);
    expectStatus(await phone.call('post', '/push/devices/confirm', { nonce: nonceFor(expo, rotated) }), 200);
    await publish(company, [driver.userId]);
    await dispatchPushes();
    expect(expo.to(rotated, 'notification')).toHaveLength(1);
  });

  it('survives token refresh and is revoked by every way a login ends', async () => {
    const company = await newCompany('pushd');
    const driver = await newDriver(company, 'Sami');
    const status = async (id: string) => (await PushDevice.findById(id))!.status;

    const refreshed = await readyPhone(expo, driver.email);
    const pair = await request(app).post('/api/v1/auth/token/refresh').send({ refreshToken: refreshed.refreshToken, deviceId: refreshed.deviceId });
    expectStatus(pair, 200);
    expect(await status(refreshed.id)).toBe('active');
    expect((await refreshed.call('get', '/push/devices/current', undefined, pair.body.data.accessToken)).body.data.id).toBe(refreshed.id);
    // Replaying the old refresh token is treated as theft and ends the whole login.
    await request(app).post('/api/v1/auth/token/refresh').send({ refreshToken: refreshed.refreshToken, deviceId: refreshed.deviceId });
    expect(await status(refreshed.id)).toBe('revoked');

    const loggedOut = await readyPhone(expo, driver.email);
    const kept = await readyPhone(expo, driver.email);
    await publish(company, [driver.userId]);
    expectStatus(await loggedOut.call('post', '/auth/logout'), 200);
    expect([await status(loggedOut.id), await status(kept.id)]).toEqual(['revoked', 'active']);
    expect((await PushDelivery.findOne({ pushDeviceId: loggedOut.id }))!.status).toBe('skipped');
    expect((await PushDevice.findById(loggedOut.id))!.expoPushToken).toBeNull();

    expectStatus(await company.owner.post(`/api/v1/users/${driver.userId}/status`).send({ status: 'suspended' }), 200);
    expect(await status(kept.id)).toBe('revoked');
    await dispatchPushes();
    expect(expo.sent.filter(message => message.data?.kind === 'notification')).toHaveLength(0);
  });
});

describe('push delivery', () => {
  it('sends once per phone and separates provider acceptance from provider confirmation', async () => {
    const company = await newCompany('pushe');
    const driver = await newDriver(company, 'Sami');
    const a = await readyPhone(expo, driver.email);
    const b = await readyPhone(expo, driver.email, 'ios');
    await publish(company, [driver.userId, company.ownerId]);
    await Promise.all([dispatchPushes(), dispatchPushes(), dispatchPushes()]);
    expect(expo.to(a.token)).toHaveLength(1);
    expect(expo.to(b.token)).toHaveLength(1);
    expect(expo.to(a.token)[0]).toMatchObject({ badge: 2, data: { kind: 'notification', destination: { kind: 'expense' } } });
    expect(await PushDelivery.countDocuments({ status: 'accepted' })).toBe(2);
    expect(await checkReceipts()).toBe(0);

    await due();
    const [one, two] = await PushDelivery.find({}).sort({ _id: 1 });
    expo.receipts.set(one!.ticketId!, { kind: 'ok' });
    expo.receipts.set(two!.ticketId!, { kind: 'invalid_device', code: 'DeviceNotRegistered' });
    await checkReceipts();
    expect(await PushDelivery.findById(one!._id)).toMatchObject({ status: 'provider_confirmed' });
    expect(await PushDelivery.findById(two!._id)).toMatchObject({ status: 'failed', errorCode: 'DeviceNotRegistered' });
    expect((await PushDevice.findById(two!.pushDeviceId))!.status).toBe('invalid');
  });

  it('retries a temporary failure, stops at the deadline, and never retries a permanent one', async () => {
    const company = await newCompany('pushf');
    const driver = await newDriver(company, 'Sami');
    await readyPhone(expo, driver.email);
    expo.reply({ kind: 'retry', code: 'NetworkError', uncertain: true });
    await publish(company, [driver.userId]);
    await dispatchPushes();
    const row = await PushDelivery.findOne({});
    expect(row).toMatchObject({ status: 'retry_wait', attempts: 1, possibleDuplicate: true, deleteAt: null });
    expect(row!.nextAttemptAt!.getTime() - Date.now()).toBeGreaterThan(25_000);
    expo.accept();
    await due();
    await dispatchPushes();
    expect(await PushDelivery.findOne({})).toMatchObject({ status: 'accepted', attempts: 2 });

    await publish(company, [driver.userId], { dedupKey: 'deadline' });
    await PushDelivery.updateMany({ status: 'queued' }, { $set: { sendDeadlineAt: new Date(Date.now() - 1) } });
    await dispatchPushes();
    expect(await PushDelivery.countDocuments({ status: 'expired' })).toBe(1);

    expo.reply({ kind: 'permanent', code: 'MessageTooBig' });
    await publish(company, [driver.userId], { dedupKey: 'permanent' });
    await dispatchPushes();
    const failed = await PushDelivery.findOne({ status: 'failed' });
    expect(failed!.deleteAt).not.toBeNull();
    expect(failed!.nextAttemptAt).toBeNull();
  });

  it('recovers a delivery whose worker stopped, and ignores that worker if it returns', async () => {
    const company = await newCompany('pushg');
    const driver = await newDriver(company, 'Sami');
    await readyPhone(expo, driver.email);
    await publish(company, [driver.userId]);
    let finish: () => void = () => undefined;
    let calls = 0;
    const { setPushTransport } = await import('../src/modules/notifications/push-provider');
    setPushTransport({
      send: async messages => {
        calls += 1;
        const ticket = `call-${calls}`;
        if (calls === 1) await new Promise<void>(resolve => (finish = resolve));
        return messages.map(() => ({ kind: 'accepted', ticketId: ticket }));
      },
      receipts: async () => new Map()
    });
    const stuck = dispatchPushes();
    await vi.waitFor(() => expect(calls).toBe(1));
    await PushDelivery.updateMany({ status: 'sending' }, { $set: { lockedUntil: new Date(0), nextAttemptAt: new Date(0) } });
    await dispatchPushes();
    finish();
    await stuck;
    expect(await PushDelivery.findOne({})).toMatchObject({ status: 'accepted', ticketId: 'call-2', possibleDuplicate: true });
  });

  it('checks preference, read state, permission, relevance and login again before sending', async () => {
    const company = await newCompany('pushh');
    const driver = await newDriver(company, 'Sami');
    const phone = await readyPhone(expo, driver.email);
    const outcome = async (key: string) => {
      await dispatchPushes();
      const note = await within(company, async () => Notification.findOne({ dedupKey: key }));
      return (await PushDelivery.findOne({ notificationId: note!._id }))!;
    };
    await publish(company, [driver.userId], { dedupKey: 'read' });
    await driver.agent.post('/api/v1/notifications/read-all').send({});
    expect(await outcome('read')).toMatchObject({ status: 'skipped', reason: 'already_read' });

    await publish(company, [driver.userId], { dedupKey: 'pref' });
    await driver.agent.patch('/api/v1/notifications/preferences').send({ categories: { expense: { push: false } } });
    expect(await outcome('pref')).toMatchObject({ status: 'skipped', reason: 'category_disabled' });
    await driver.agent.patch('/api/v1/notifications/preferences').send({ categories: { expense: { push: true, inApp: false } } });
    // Hiding a category in the inbox does not turn its push off.
    await publish(company, [driver.userId], { dedupKey: 'push-only' });
    expect(await outcome('push-only')).toMatchObject({ status: 'accepted' });

    await publish(company, [driver.userId], { dedupKey: 'subject', subjectKey: 'thing:1' });
    await within(company, () => settleSubject(null, 'thing:1'));
    expect(await outcome('subject')).toMatchObject({ status: 'cancelled', reason: 'superseded' });

    await publish(company, [driver.userId, company.ownerId], { dedupKey: 'needs', requires: ['expenses.approve'] });
    expect(await within(company, async () => Notification.countDocuments({ dedupKey: 'needs' }))).toBe(1);

    await publish(company, [driver.userId], { dedupKey: 'login' });
    await RefreshToken.updateMany({ userId: driver.userId }, { $set: { expiresAt: new Date(0) } });
    expect(await outcome('login')).toMatchObject({ status: 'skipped', reason: 'no_active_login' });
    await RefreshToken.updateMany({ userId: driver.userId }, { $set: { expiresAt: new Date(Date.now() + 1e9) } });
    await Company.updateOne({ _id: company.companyId }, { $set: { status: 'suspended' } });
    await publish(company, [driver.userId], { dedupKey: 'suspended' });
    expect(await PushDelivery.countDocuments({ status: 'queued' })).toBe(0);
    expect(expo.to(phone.token, 'notification')).toHaveLength(1);
  });

  it('holds during quiet hours and sends afterwards', async () => {
    const company = await newCompany('pushi');
    const driver = await newDriver(company, 'Sami');
    await readyPhone(expo, driver.email);
    const minute = new Date().getUTCHours() * 60 + new Date().getUTCMinutes();
    const save = (enabled: boolean) => driver.agent.patch('/api/v1/notifications/preferences').send({ timezone: 'UTC', quietHours: { enabled, startMinutes: (minute + 1430) % 1440, endMinutes: (minute + 60) % 1440 } });
    expectStatus(await save(true), 200);
    await publish(company, [driver.userId], { dedupKey: 'quiet' });
    await publish(company, [driver.userId], { dedupKey: 'urgent', type: 'service.cancelled', destination: { kind: 'driver_home' } });
    const held = (await PushDelivery.findOne({ status: 'held' }))!;
    expect(held.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now() + 55 * 60_000);
    expect(held.sendDeadlineAt.getTime()).toBeGreaterThan(held.nextAttemptAt!.getTime());
    await dispatchPushes();
    expect(expo.sent.map(message => message.title)).toHaveLength(1);
    expect(await inbox(driver.agent)).toHaveLength(3);
    await due();
    await dispatchPushes();
    expect(await PushDelivery.findById(held._id)).toMatchObject({ status: 'held', attempts: 0 });
    await save(false);
    await PushDelivery.updateOne({ _id: held._id }, { $set: { nextAttemptAt: new Date(0) } });
    await dispatchPushes();
    expect(await PushDelivery.findById(held._id)).toMatchObject({ status: 'accepted' });
  });

  it('gives up on a receipt after a day and lets an operator requeue a failure once', async () => {
    const company = await newCompany('pushj');
    const driver = await newDriver(company, 'Sami');
    await readyPhone(expo, driver.email);
    await publish(company, [driver.userId], { dedupKey: 'unknown' });
    await dispatchPushes();
    await PushDelivery.updateMany({}, { $set: { ticketAcceptedAt: new Date(Date.now() - 25 * 3600_000), nextAttemptAt: new Date(0) } });
    await checkReceipts();
    expect(await PushDelivery.findOne({})).toMatchObject({ status: 'outcome_unknown' });

    expo.reply({ kind: 'permanent', code: 'MismatchSenderId' });
    await publish(company, [driver.userId], { dedupKey: 'failed', title: 'Secret title' });
    await dispatchPushes();
    const failed = (await PushDelivery.findOne({ status: 'failed' }))!;
    const url = `/api/v1/platform/notification-failures/pushes/${String(failed._id)}/requeue`;
    expect((await company.owner.post(url)).status).toBe(403);
    const listed = await company.platform.get('/api/v1/platform/notification-failures?kind=pushes');
    expect(listed.body.data).toMatchObject({ total: 1, items: [{ error: 'MismatchSenderId', canRequeue: true }] });
    expect(JSON.stringify(listed.body)).not.toMatch(/Secret|ExponentPushToken/);
    expectStatus(await company.platform.post(url), 200);
    await dispatchPushes();
    expect((await company.platform.post(url)).status).toBe(422);

    await OutboxEvent.create([{ companyId: company.companyId, type: 'notification.publish', status: 'dead', attempts: 10, lastError: 'boom', createdAt: new Date() }]);
    const dead = (await company.platform.get('/api/v1/platform/notification-failures?kind=events')).body.data;
    expect(dead.total).toBe(1);
    expectStatus(await company.platform.post(`/api/v1/platform/notification-failures/events/${dead.items[0].id}/requeue`), 200);
    expect((await OutboxEvent.findById(dead.items[0].id))!.status).toBe('pending');
  });

  it('creates deliveries once when several consumers handle the same event', async () => {
    const company = await newCompany('pushk');
    const driver = await newDriver(company, 'Sami');
    await readyPhone(expo, driver.email);
    const payload = { type: 'expense.approved' as const, dedupKey: 'same', userIds: [driver.userId], title: 'T', body: 'B', destination: { kind: 'expense' as const }, subjectKey: null, requires: null, context: null, announcementId: null };
    await within(company, () => Promise.all(Array.from({ length: 6 }, () => deliverNotification(payload))));
    expect(await PushDelivery.countDocuments({})).toBe(1);
  });
});

describe('Expo transport over real HTTP', () => {
  it('classifies replies, isolates a malformed message and never throws', async () => {
    let handler: (body: any) => { status: number; json: unknown; headers?: Record<string, string> } = () => ({ status: 200, json: {} });
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', chunk => (raw += String(chunk)));
      req.on('end', () => {
        const out = handler(JSON.parse(raw));
        res.writeHead(out.status, { 'content-type': 'application/json', ...out.headers });
        res.end(JSON.stringify(out.json));
      });
    });
    await new Promise<void>(resolve => server.listen(0, resolve));
    const { port } = server.address() as AddressInfo;
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => real(`http://127.0.0.1:${port}`, init));
    try {
      const messages = [{ to: 'a' }, { to: 'b' }];
      handler = () => ({ status: 200, json: { data: [{ status: 'ok', id: 't1' }, { status: 'error', details: { error: 'DeviceNotRegistered' } }] } });
      expect(await expoTransport.send(messages)).toEqual([{ kind: 'accepted', ticketId: 't1' }, { kind: 'invalid_device', code: 'DeviceNotRegistered' }]);
      handler = () => ({ status: 429, json: { errors: [{ code: 'TOO_MANY_REQUESTS' }] }, headers: { 'retry-after': '90' } });
      expect(await expoTransport.send([messages[0]!])).toEqual([{ kind: 'retry', code: 'TOO_MANY_REQUESTS', uncertain: false, retryAfterMs: 90_000 }]);
      handler = body => (body.some((item: { to: string }) => item.to === 'b') ? { status: 400, json: { errors: [{ code: 'VALIDATION_ERROR' }] } } : { status: 200, json: { data: [{ status: 'ok', id: 't2' }] } });
      expect(await expoTransport.send(messages)).toEqual([{ kind: 'accepted', ticketId: 't2' }, { kind: 'permanent', code: 'VALIDATION_ERROR' }]);
      handler = () => ({ status: 503, json: {} });
      expect((await expoTransport.send([messages[0]!]))[0]).toMatchObject({ kind: 'retry', uncertain: true });
      handler = () => ({ status: 200, json: { data: { t1: { status: 'ok' }, t2: { status: 'error', details: { error: 'InvalidCredentials' } } } } });
      const receipts = await expoTransport.receipts(['t1', 't2', 't3']);
      expect(receipts.get('t1')).toEqual({ kind: 'ok' });
      expect(receipts.get('t2')).toMatchObject({ kind: 'retry', code: 'InvalidCredentials' });
      expect(receipts.has('t3')).toBe(false);
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      expect((await expoTransport.send([messages[0]!]))[0]).toMatchObject({ kind: 'retry', code: 'NetworkError', uncertain: true });
      expect((await expoTransport.receipts(['t1'])).size).toBe(0);
    } finally {
      vi.unstubAllGlobals();
      server.close();
    }
  });
});
