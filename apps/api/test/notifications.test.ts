import http from 'node:http';
import type { AddressInfo } from 'node:net';
import mongoose from 'mongoose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NOTIFICATION_TYPES, defaultPreferences, mobilePath, offerAlertSchedule, pushDecision, quietHoursEnd, readDestination, webPath } from '@vsp/shared';
import { runAsSystem } from '../src/core/db/tenant-context';
import { withTransaction } from '../src/core/db/transaction';
import { OutboxEvent } from '../src/core/outbox/outbox.model';
import { drainOutbox, OUTBOX_MAX_ATTEMPTS, pauseOutboxTypes, registerDurableConsumer, relayOnce } from '../src/core/outbox/relay';
import { hub } from '../src/core/realtime/hub';
import { Notification, Role } from '../src/modules/access/models';
import { deliverNotification } from '../src/modules/notifications/consumer';
import { applyNotificationMigration, planNotificationMigration, verifyNotificationMigration } from '../src/modules/notifications/migrate';
import { publishNotification, type PublishInput, type PublishPayload } from '../src/modules/notifications/publish';
import { app, expectStatus, inbox, login, newCompany, newDriver, PASSWORD, type TestCompany } from './dispatch-fixture';

afterEach(() => pauseOutboxTypes([]));

const within = <T>(company: TestCompany, fn: () => Promise<T>) => runAsSystem(company.companyId, 'test', fn);
const publish = (company: TestCompany, input: Partial<PublishInput> & { userIds: string[] }) =>
  within(company, () =>
    withTransaction(session =>
      publishNotification(session, { type: 'expense.approved', dedupKey: 'expense:1', title: 'Expense approved', body: 'Fuel', destination: { kind: 'expense' }, ...input })
    )
  );
const payload = (userIds: string[], dedupKey: string): PublishPayload => ({
  type: 'expense.approved', dedupKey, userIds, title: 'T', body: 'B', destination: { kind: 'expense' }, subjectKey: null, requires: null, context: null, announcementId: null, priority: null
});

describe('shared notification rules', () => {
  it('builds links only from known kinds and well-formed ids', () => {
    const id = 'a'.repeat(24);
    expect(webPath({ kind: 'service', id })).toBe(`/services?open=${id}`);
    expect(mobilePath({ kind: 'offer', id })).toBe(`/offer/${id}`);
    expect(readDestination({ kind: 'service', id: '../admin' })).toEqual({ kind: 'service', id: null });
    expect(readDestination({ kind: 'javascript:alert(1)' })).toEqual({ kind: 'inbox' });
    expect(webPath('https://evil.test')).toBe('/admin/notifications');
  });

  it('holds ordinary push during quiet hours across midnight and daylight saving, but never urgent types', () => {
    const prefs = { ...defaultPreferences(), quietHours: { enabled: true, startMinutes: 22 * 60, endMinutes: 7 * 60 } };
    expect(quietHoursEnd(prefs, new Date('2026-12-31T19:30:00Z'), 'Asia/Dubai')?.toISOString()).toBe('2027-01-01T03:00:00.000Z');
    expect(quietHoursEnd(prefs, new Date('2026-12-31T10:00:00Z'), 'Asia/Dubai')).toBeNull();
    // London clocks go forward at 01:00 on 29 March 2026, so 07:00 local is 06:00 UTC.
    expect(quietHoursEnd(prefs, new Date('2026-03-28T23:00:00Z'), 'Europe/London')?.toISOString()).toBe('2026-03-29T06:00:00.000Z');
    const night = new Date('2026-12-31T19:30:00Z');
    expect(pushDecision('expense.approved', prefs, night, 'Asia/Dubai').action).toBe('hold');
    expect(pushDecision('service.cancelled', prefs, night, 'Asia/Dubai').action).toBe('send');
    expect(pushDecision('dispatch.accepted', prefs, night, 'Asia/Dubai')).toEqual({ action: 'skip', reason: 'in_app_only' });
  });

  it('repeats an offer alert on the approved schedule and stops before expiry', () => {
    expect(offerAlertSchedule(300)).toEqual([0, 30, 60, 90, 120, 180, 240]);
    expect(offerAlertSchedule(60)).toEqual([0, 30]);
    expect(Math.max(...offerAlertSchedule(1800))).toBeLessThanOrEqual(1785);
  });
});

describe('publishing and inbox', () => {
  it('writes one item per person under duplicate and concurrent delivery', async () => {
    const company = await newCompany('ntfa');
    const driver = await newDriver(company, 'Sami');
    await publish(company, { userIds: [company.ownerId, driver.userId, driver.userId] });
    await publish(company, { userIds: [company.ownerId, driver.userId] });
    await drainOutbox();
    await within(company, () => Promise.all(Array.from({ length: 8 }, () => deliverNotification(payload([company.ownerId, driver.userId], 'race')))));
    expect((await inbox(company.owner)).filter(row => row.type === 'expense.approved')).toHaveLength(2);
    expect(await within(company, async () => Notification.countDocuments({ dedupKey: 'race' }))).toBe(2);
  });

  it('excludes the actor, inactive users and users of another company, and disappears on rollback', async () => {
    const company = await newCompany('ntfb');
    const other = await newCompany('ntfc');
    const driver = await newDriver(company, 'Sami');
    await publish(company, { userIds: [company.ownerId, driver.userId, other.ownerId], actorId: company.ownerId });
    await expect(
      within(company, () =>
        withTransaction(async session => {
          await publishNotification(session, { type: 'expense.approved', dedupKey: 'rolled-back', userIds: [driver.userId], title: 'x', body: 'x', destination: { kind: 'expense' } });
          throw new Error('business failure');
        })
      )
    ).rejects.toThrow('business failure');
    await drainOutbox();
    expect(await inbox(company.owner)).toHaveLength(0);
    expect(await inbox(other.owner)).toHaveLength(0);
    expect((await inbox(driver.agent)).map(row => row.type).filter(type => type !== 'shift.assigned')).toEqual(['expense.approved']);
  });

  it('applies the same visibility rule to list, count and read-all, and protects other people\'s items', async () => {
    const company = await newCompany('ntfd');
    const other = await newCompany('ntfe');
    const driver = await newDriver(company, 'Sami');
    const count = async () => (await driver.agent.get('/api/v1/notifications/unread-count')).body.data.unread;
    expectStatus(await driver.agent.patch('/api/v1/notifications/preferences').send({ categories: { expense: { inApp: false }, account: { inApp: false } } }), 200);
    await publish(company, { userIds: [driver.userId], dedupKey: 'hidden' });
    await publish(company, { userIds: [driver.userId], type: 'account.security', dedupKey: 'required', destination: { kind: 'inbox' } });
    await publish(company, { userIds: [driver.userId], type: 'leave.decided', dedupKey: 'leave', destination: { kind: 'my_leave' } });
    await drainOutbox();
    expect((await inbox(driver.agent)).map(row => row.type).sort()).toEqual(['account.security', 'leave.decided', 'shift.assigned']);
    expect(await count()).toBe(3);

    const item = (await driver.agent.get('/api/v1/notifications?category=attendance')).body.data.find((row: { type: string }) => row.type === 'leave.decided');
    expect(item).toBeTruthy();
    for (const agent of [company.owner, other.owner]) {
      expect((await agent.get(`/api/v1/notifications/${item.id}`)).status).toBe(404);
      expect((await agent.post(`/api/v1/notifications/${item.id}/read`).send({})).status).toBe(404);
    }
    const first = await driver.agent.post(`/api/v1/notifications/${item.id}/read`).send({ source: 'push' });
    const again = await driver.agent.post(`/api/v1/notifications/${item.id}/read`);
    expect(again.body.data.readAt).toBe(first.body.data.readAt);
    expect(await count()).toBe(2);
    expect((await driver.agent.get('/api/v1/notifications?unread=1')).body.data).toHaveLength(2);
    expectStatus(await driver.agent.post('/api/v1/notifications/read-all').send({}), 200);
    expect(await count()).toBe(0);
    // The hidden item is untouched, so nobody appears to have read something they never saw.
    expect(await within(company, async () => Notification.findOne({ dedupKey: 'hidden' }))).toMatchObject({ inApp: false, readAt: null });
  });

  it('pages without gaps or repeats and validates preferences', async () => {
    const company = await newCompany('ntff');
    for (let index = 0; index < 7; index += 1) await publish(company, { userIds: [company.ownerId], dedupKey: `page:${index}` });
    await drainOutbox();
    const seen: string[] = [];
    let cursor = '';
    do {
      const page = await company.owner.get(`/api/v1/notifications?limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      seen.push(...page.body.data.map((row: { id: string }) => row.id));
      cursor = page.body.meta.nextCursor ?? '';
    } while (cursor);
    expect(new Set(seen).size).toBe(7);
    expect(seen).toHaveLength(7);

    const save = (body: object) => company.owner.patch('/api/v1/notifications/preferences').send(body);
    expect((await save({ timezone: 'Mars/Base' })).status).toBe(400);
    expect((await save({ categories: { secrets: { push: true } } })).status).toBe(400);
    expect((await save({ quietHours: { startMinutes: 1440 } })).status).toBe(400);
    await Promise.all([save({ quietHours: { enabled: true } }), save({ timezone: 'Asia/Dubai' }), save({ categories: { fleet: { push: false } } })]);
    const stored = (await company.owner.get('/api/v1/notifications/preferences')).body.data;
    expect(stored).toMatchObject({ quietHours: { enabled: true, startMinutes: 1320 }, timezone: 'Asia/Dubai', categories: { fleet: { inApp: true, push: false } } });
    expect(Object.keys(NOTIFICATION_TYPES).length).toBeGreaterThan(30);
  });
});

describe('outbox failure handling', () => {
  it('backs off a failing event, lets later events pass, then marks it dead', async () => {
    const company = new mongoose.Types.ObjectId();
    let broken = true;
    const handled: number[] = [];
    registerDurableConsumer('test.flaky', async event => {
      const { n } = event.payload as { n: number };
      if (n === 1 && broken) throw new Error('consumer down');
      handled.push(n);
    });
    const base = { companyId: company, type: 'test.flaky', status: 'pending', attempts: 0, createdAt: new Date() };
    const [bad] = await OutboxEvent.create([{ ...base, payload: { n: 1 } }, { ...base, payload: { n: 2 } }]);
    await drainOutbox();
    expect(handled).toEqual([2]);
    const waiting = await OutboxEvent.findById(bad!._id);
    expect(waiting).toMatchObject({ status: 'pending', attempts: 1, lastError: 'consumer down', deleteAt: null });
    expect(waiting!.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now() - 100);

    await OutboxEvent.updateOne({ _id: bad!._id }, { $set: { attempts: OUTBOX_MAX_ATTEMPTS - 1, nextAttemptAt: null } });
    await drainOutbox();
    expect(await OutboxEvent.findById(bad!._id)).toMatchObject({ status: 'dead', deleteAt: null });
    broken = false;
    await OutboxEvent.updateOne({ _id: bad!._id }, { $set: { status: 'pending', attempts: 0 } });
    await drainOutbox();
    expect(handled).toEqual([2, 1]);
  });

  it('fences a relay that lost its lease and leaves paused types waiting', async () => {
    const company = new mongoose.Types.ObjectId();
    let release: () => void = () => undefined;
    let runs = 0;
    registerDurableConsumer('test.slow', async () => {
      runs += 1;
      if (runs === 1) await new Promise<void>(resolve => (release = resolve));
    });
    const [event] = await OutboxEvent.create([{ companyId: company, type: 'test.slow', status: 'pending', attempts: 0, createdAt: new Date() }]);
    pauseOutboxTypes(['test.slow']);
    expect(await relayOnce()).toBe(false);
    pauseOutboxTypes([]);

    const slow = relayOnce();
    await vi.waitFor(() => expect(runs).toBe(1));
    await OutboxEvent.updateOne({ _id: event!._id }, { $set: { lockedUntil: new Date(0) } });
    expect(await relayOnce()).toBe(true);
    const settled = await OutboxEvent.findById(event!._id);
    expect(settled!.status).toBe('dispatched');
    release();
    await slow;
    expect((await OutboxEvent.findById(event!._id))!.dispatchedAt).toEqual(settled!.dispatchedAt);
  });
});

describe('live stream', () => {
  async function open(port: number, email: string) {
    const api = `http://127.0.0.1:${port}/api/v1`;
    const signed = await fetch(`${api}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PASSWORD }) });
    const cookie = signed.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    let text = '';
    let ended = false;
    const res = await new Promise<http.IncomingMessage>(resolve => http.get(`${api}/stream`, { headers: { cookie } }, resolve));
    res.on('data', chunk => (text += String(chunk)));
    res.on('end', () => (ended = true));
    return { status: res.statusCode, text: () => text, ended: () => ended, close: () => res.destroy(), logout: () => fetch(`${api}/auth/logout`, { method: 'POST', headers: { cookie, origin: 'http://localhost:3000' } }) };
  }

  it('hints only the recipient, carries no text, and closes when access ends', async () => {
    const company = await newCompany('ntfg');
    const other = await newCompany('ntfh');
    const driver = await newDriver(company, 'Sami');
    const server = app.listen(0);
    const { port } = server.address() as AddressInfo;
    try {
      const mine = await open(port, driver.email);
      const owner = await open(port, `owner@${company.slug}.test`);
      const foreign = await open(port, `owner@${other.slug}.test`);
      expect([mine.status, owner.status, foreign.status]).toEqual([200, 200, 200]);
      await publish(company, { userIds: [driver.userId], title: 'Private title', body: 'Private body' });
      await drainOutbox();
      await vi.waitFor(() => expect(mine.text()).toContain('event: notification.created'));
      expect(mine.text()).not.toContain('Private');
      expect(owner.text() + foreign.text()).not.toContain('notification');
      expect(mine.text()).not.toContain(driver.userId);

      expectStatus(await company.owner.post(`/api/v1/users/${driver.userId}/status`).send({ status: 'suspended' }), 200);
      await vi.waitFor(() => expect(mine.ended()).toBe(true));
      expect(owner.ended()).toBe(false);
      await owner.logout();
      await vi.waitFor(() => expect(owner.ended()).toBe(true));
      foreign.close();
      await vi.waitFor(() => expect(hub.size()).toBe(0));
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});

describe('notification migration', () => {
  it('reports first, changes only what is missing, and can be repeated', async () => {
    const company = await newCompany('ntfi');
    await within(company, async () => {
      await Role.updateMany({}, { $pull: { permissionKeys: 'services.view' } });
      await Notification.collection.insertOne({ companyId: company.companyId, userId: new mongoose.Types.ObjectId(company.ownerId), type: 'support.requested', title: 'Old', body: 'Old', link: '/admin/support', dedupKey: 'old', readAt: null, createdAt: new Date() });
    });
    const dry = await planNotificationMigration();
    expect(dry.complete).toBe(false);
    expect(dry.steps['02-notification-categories']).toEqual({ notifications: 1 });
    expect(Number(dry.steps['04-service-read-permission']!.roles)).toBeGreaterThan(0);
    expect((await verifyNotificationMigration()).complete).toBe(false);

    const [one, two] = await Promise.allSettled([applyNotificationMigration(), applyNotificationMigration()]);
    expect([one, two].filter(result => result.status === 'fulfilled').length).toBeGreaterThanOrEqual(1);
    expect(await verifyNotificationMigration()).toMatchObject({ complete: true });
    expect((await applyNotificationMigration()).steps['02-notification-categories']).toEqual({ notifications: 0 });
    await within(company, async () => {
      const roles = await Role.find({});
      expect(roles.filter(role => role.permissionKeys.includes('services.create')).every(role => role.permissionKeys.includes('services.view'))).toBe(true);
      expect(roles.find(role => role.name === 'Driver')!.permissionKeys).toEqual([]);
    });
    const [old] = await inbox(await login(`owner@${company.slug}.test`));
    expect(old).toMatchObject({ category: 'approval', link: '/admin/support' });
  });
});
