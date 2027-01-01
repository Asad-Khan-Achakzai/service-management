import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deviceReadiness, driverReadiness, READINESS_STALE_AFTER_MS } from '@vsp/shared';
import { runAsSystem } from '../src/core/db/tenant-context';
import { drainOutbox } from '../src/core/outbox/relay';
import { PushDevice } from '../src/modules/notifications/push.models';
import { OfferAlert } from '../src/modules/offers/offer-alert.model';
import { dispatchOneOffer } from '../src/modules/offers/offer-dispatcher';
import { ServiceAssignment } from '../src/modules/ops/models';
import { app, assign, expectStatus, inbox, newCompany, newDriver, newService, reassign, respond, serviceNow, unique, type TestCompany } from './dispatch-fixture';
import { fakeExpo, GOOD, pushOff, pushOn, readyPhone, type FakeExpo } from './push-fixture';

let expo: FakeExpo;
beforeEach(() => {
  expo = fakeExpo();
  pushOn();
});
afterEach(pushOff);

const tick = async () => {
  for (let guard = 0; guard < 20 && (await dispatchOneOffer()); guard += 1);
};
/** Move an offer back in time, on the assignment and on its alert, instead of waiting. */
const age = async (company: TestCompany, id: string, seconds: number) => {
  const shift = (date: Date) => new Date(date.getTime() - seconds * 1000);
  await runAsSystem(company.companyId, 'test', async () => {
    const assignment = (await ServiceAssignment.findById(id))!;
    await ServiceAssignment.updateOne({ _id: id }, { $set: { offeredAt: shift(assignment.offeredAt), expiresAt: shift(assignment.expiresAt) } });
  });
  const alert = (await OfferAlert.findOne({ assignmentId: id }))!;
  await OfferAlert.updateOne({ _id: alert._id }, { $set: { offeredAt: shift(alert.offeredAt), expiresAt: shift(alert.expiresAt), nextActionAt: new Date(0) } });
};
const types = async (company: TestCompany) => {
  await drainOutbox();
  return (await inbox(company.owner)).map(row => row.type);
};

describe('readiness', () => {
  const now = new Date();
  const device = (over: object = {}, caps: object = {}) => ({ platform: 'android' as const, capabilities: { ...GOOD, ...caps }, testConfirmedAt: now, lastEvidenceAt: now, ...over });

  it('separates ready, limited, stale and unavailable without a 24-hour rule', () => {
    expect(deviceReadiness(device(), now).state).toBe('ready');
    expect(deviceReadiness(device({ lastEvidenceAt: new Date(now.getTime() - 3 * 86_400_000) }), now).state).toBe('ready');
    expect(deviceReadiness(device({ lastEvidenceAt: new Date(now.getTime() - READINESS_STALE_AFTER_MS - 1) }), now)).toEqual({ state: 'stale', reasons: ['not_seen_recently'] });
    expect(deviceReadiness(device({}, { fullScreen: 'denied' }), now)).toEqual({ state: 'limited', reasons: ['full_screen_denied'] });
    expect(deviceReadiness(device({}, { incomingChannel: 'blocked' }), now).state).toBe('unavailable');
    expect(deviceReadiness(device({ testConfirmedAt: null }), now)).toEqual({ state: 'unavailable', reasons: ['setup_incomplete'] });
    expect(driverReadiness([], now)).toEqual({ state: 'unavailable', reasons: ['no_device'] });
    expect(driverReadiness([device({ testConfirmedAt: null }), device()], now).state).toBe('ready');
  });
});

describe('incoming service alert', () => {
  it('rings both phones, records separate evidence, and stops the other phone after an answer', async () => {
    const company = await newCompany('alerta');
    const driver = await newDriver(company, 'Sami');
    const android = await readyPhone(expo, driver.email);
    const iphone = await readyPhone(expo, driver.email, 'ios');
    const service = await newService(company);
    const offer = await assign(company, service, driver);
    await Promise.all([dispatchOneOffer(), dispatchOneOffer(), dispatchOneOffer()]);

    const [ring] = expo.to(android.token);
    expect(expo.to(android.token)).toHaveLength(1);
    expect(ring!.title).toBeUndefined();
    expect(ring!.body).toBeUndefined();
    expect(ring!.data).not.toHaveProperty('title');
    expect(ring!.data).not.toHaveProperty('message');
    expect(ring!.data).toMatchObject({ kind: 'offer', action: 'ring', assignmentId: offer, seq: 1 });
    expect(ring!.ttl).toBeLessThanOrEqual(300);
    const [apple] = expo.to(iphone.token);
    expect(apple).toMatchObject({ interruptionLevel: 'time-sensitive', categoryId: 'vsp-offer', collapseId: `offer-${offer}` });
    expect(apple!.data).not.toHaveProperty('receiptSecret');
    for (const message of [ring, apple]) expect(JSON.stringify(message)).not.toMatch(/Karim|\+97155|Sheikh Zayed|Toyota/);

    const receipt = { assignmentId: offer, deviceId: android.id, secret: String(ring!.data!.receiptSecret), shown: true };
    const post = (body: object) => request(app).post('/api/v1/push/offer-receipts').send(body);
    expect((await post({ ...receipt, secret: 'z'.repeat(43) })).status).toBe(404);
    expect((await post({ ...receipt, deviceId: iphone.id })).status).toBe(404);
    expectStatus(await post(receipt), 200);
    expectStatus(await iphone.call('post', `/driver/offers/${offer}/seen`), 200);
    const progress = (await company.owner.get(`/api/v1/services/${service.id}/offer`)).body.data;
    expect(progress).toMatchObject({ state: 'offered', alertsSent: 1, unreachable: false });
    const byPlatform = Object.fromEntries(progress.devices.map((row: { platform: string }) => [row.platform, row]));
    expect(byPlatform.android).toMatchObject({ shownByPhone: true, openedAt: null, acceptedByProviderAt: null });
    expect(byPlatform.ios).toMatchObject({ receivedByPhoneAt: null });
    expect(byPlatform.ios.openedAt).not.toBeNull();
    expect(JSON.stringify(progress)).not.toMatch(/ExponentPushToken|receiptSecret|seed/);

    expo.clear();
    expectStatus(await iphone.call('post', `/driver/assignments/${offer}/respond`, { decision: 'accepted' }), 200);
    await tick();
    expect(expo.to(iphone.token)).toHaveLength(0);
    expect(expo.to(android.token)).toHaveLength(1);
    expect(expo.to(android.token)[0]!.data).toMatchObject({ action: 'stop', seq: 2, outcome: 'accepted' });
    expect(await OfferAlert.findOne({ assignmentId: offer })).toMatchObject({ state: 'closed', nextActionAt: null });
    await tick();
    expect(expo.sent).toHaveLength(1);
  });

  it('repeats on schedule, pauses while open, warns at half time and expires', async () => {
    const company = await newCompany('alertb');
    const driver = await newDriver(company, 'Sami');
    const phone = await readyPhone(expo, driver.email);
    const service = await newService(company);
    const offer = await assign(company, service, driver);
    await tick();
    await tick();
    expect(expo.to(phone.token)).toHaveLength(1);
    await age(company, offer, 31);
    await tick();
    expect(expo.to(phone.token).map(message => message.data!.seq)).toEqual([1, 2]);

    await phone.call('post', `/driver/offers/${offer}/seen`);
    await age(company, offer, 30);
    await tick();
    expect(expo.to(phone.token)).toHaveLength(2);
    expect(await types(company)).not.toContain('dispatch.no_response');

    await age(company, offer, 100);
    await tick();
    await tick();
    expect((await types(company)).filter(type => type === 'dispatch.no_response')).toHaveLength(1);

    expo.clear();
    await age(company, offer, 200);
    await tick();
    expect((await serviceNow(company, service.id)).status).toBe('pending_assignment');
    expect(expo.to(phone.token).map(message => message.data!.action)).toEqual(['stop']);
    expect(await types(company)).toContain('dispatch.expired');
    expect((await respond(driver, offer, { decision: 'accepted' })).status).toBe(409);
  });

  it('tells the assigner at once when no phone can be alerted, and only after a retry for an outage', async () => {
    const company = await newCompany('alertc');
    const silent = await newDriver(company, 'Sami');
    const offer = await assign(company, await newService(company), silent);
    await tick();
    expect((await types(company)).filter(type => type === 'dispatch.unreachable')).toHaveLength(1);
    expect((await company.owner.get(`/api/v1/dispatch/alert-readiness`)).body.data.drivers).toEqual([{ driverId: silent.id, state: 'unavailable', reasons: ['no_device'] }]);
    await age(company, offer, 160);
    await tick();
    expect(await types(company)).not.toContain('dispatch.no_response');

    const online = await newDriver(company, 'Omar');
    const phone = await readyPhone(expo, online.email);
    expo.reply({ kind: 'retry', code: 'NetworkError', uncertain: true });
    const second = await assign(company, await newService(company), online);
    await tick();
    expect((await types(company)).filter(type => type === 'dispatch.unreachable')).toHaveLength(1);
    const alert = (await OfferAlert.findOne({ assignmentId: second }))!;
    expect(alert.nextActionAt!.getTime() - Date.now()).toBeLessThan(6000);
    expo.accept();
    await OfferAlert.updateOne({ _id: alert._id }, { $set: { nextActionAt: new Date(0) } });
    await tick();
    expect(expo.to(phone.token).map(message => message.data!.seq)).toEqual([1, 2]);

    // A removed app is discovered while ringing, and the phone stops counting as ready.
    expo.reply({ kind: 'invalid_device', code: 'DeviceNotRegistered' });
    await age(company, second, 31);
    await tick();
    expect((await PushDevice.findById(phone.id))!.status).toBe('invalid');
  });

  it('never rings a cancelled or reassigned offer, even when a round is already due', async () => {
    const company = await newCompany('alertd');
    const first = await newDriver(company, 'Sami');
    const second = await newDriver(company, 'Omar');
    const phoneA = await readyPhone(expo, first.email);
    const phoneB = await readyPhone(expo, second.email);
    const service = await newService(company);
    const offer = await assign(company, service, first);
    await tick();
    const { version } = await serviceNow(company, service.id);
    const moved = await reassign(company, service.id, { driverId: second.id, version, reason: 'Closer' });
    expectStatus(moved, 200);
    await tick();
    expect(expo.to(phoneA.token).map(message => message.data!.action)).toEqual(['ring', 'stop']);
    expect(expo.to(phoneB.token).map(message => message.data!.action)).toEqual(['ring']);

    // The assignment closed but its alert row was left active, as after a partial restore.
    await runAsSystem(company.companyId, 'test', async () => ServiceAssignment.updateOne({ _id: moved.body.data.id }, { $set: { state: 'cancelled' } }));
    await OfferAlert.updateOne({ assignmentId: moved.body.data.id }, { $set: { nextActionAt: new Date(0) } });
    await tick();
    expect(expo.to(phoneB.token).map(message => message.data!.action)).toEqual(['ring', 'stop']);
    expect(await OfferAlert.countDocuments({ state: { $ne: 'closed' } })).toBe(0);
    expect((await OfferAlert.findOne({ assignmentId: offer }))!.closeReason).toBe('reassigned');
  });

  it('applies the block policy only to unavailable drivers and audits an override', async () => {
    const company = await newCompany('alerte');
    const none = await newDriver(company, 'Sami');
    const old = await newDriver(company, 'Omar');
    const phone = await readyPhone(expo, old.email);
    await PushDevice.updateOne({ _id: phone.id }, { $set: { lastSeenAt: new Date(0), lastReceiptAt: null } });
    expectStatus(await company.owner.patch('/api/v1/company/policies').send({ driverAlertPolicy: 'block' }), 200);
    const service = await newService(company);
    const ranked = (await company.owner.get(`/api/v1/services/${service.id}/recommendations`)).body.data as Array<{ id: string; alert: { state: string }; alertBlocked: boolean }>;
    expect(ranked.find(row => row.id === none.id)).toMatchObject({ alert: { state: 'unavailable' }, alertBlocked: true });
    expect(ranked.find(row => row.id === old.id)).toMatchObject({ alert: { state: 'stale' }, alertBlocked: false });
    const send = (body: object) => company.owner.post(`/api/v1/services/${service.id}/assign`).set('Idempotency-Key', unique('block')).send({ version: service.version, ...body });
    const refused = await send({ driverId: none.id });
    expect(refused.status).toBe(422);
    expect(refused.body.error.details).toMatchObject({ reason: 'driver_unreachable', canOverride: true });
    expectStatus(await send({ driverId: none.id, overrideReason: 'Driver is on the phone with me' }), 200);
    const audit = JSON.stringify((await company.owner.get('/api/v1/audit-logs')).body.data);
    expect(audit).toContain('alertPolicyOverridden');
    await assign(company, await newService(company), old);
  });

  it('works without push: offers still expire and nothing is sent', async () => {
    pushOff();
    expo = fakeExpo();
    const company = await newCompany('alertf');
    const driver = await newDriver(company, 'Sami');
    const service = await newService(company);
    const offer = await assign(company, service, driver);
    await tick();
    const current = (await driver.agent.get('/api/v1/driver/offers/current')).body.data;
    expect(current.offers.map((row: { id: string }) => row.id)).toEqual([offer]);
    await age(company, offer, 301);
    await tick();
    expect((await serviceNow(company, service.id)).status).toBe('pending_assignment');
    expect((await driver.agent.get('/api/v1/driver/offers/current')).body.data.offers).toEqual([]);
    expect(expo.sent).toHaveLength(0);
    expect(await types(company)).not.toContain('dispatch.unreachable');
  });
});
