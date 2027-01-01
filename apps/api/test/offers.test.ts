import { describe, expect, it } from 'vitest';
import { runAsSystem } from '../src/core/db/tenant-context';
import { drainOutbox } from '../src/core/outbox/relay';
import { OfferAlert } from '../src/modules/offers/offer-alert.model';
import { DriverProfile, ServiceAssignment, ServiceEvent, ServiceJob } from '../src/modules/ops/models';
import { expireOffer } from '../src/modules/ops/services';
import { assign, expectStatus, inbox, newCompany, newDriver, newService, reassign, respond, serviceNow, type TestCompany } from './dispatch-fixture';

const within = <T>(company: TestCompany, fn: () => Promise<T>) => runAsSystem(company.companyId, 'test', fn);
const openOffers = (company: TestCompany, serviceId: string) =>
  within(company, async () => ServiceAssignment.find({ serviceId, state: { $in: ['offered', 'accepted'] } }));
const lapse = (company: TestCompany, id: string) =>
  within(company, async () => ServiceAssignment.updateOne({ _id: id }, { $set: { expiresAt: new Date(Date.now() - 1000) } }));

describe('driver offers', () => {
  it('hides customer contact until acceptance and treats a repeated answer as the same answer', async () => {
    const company = await newCompany('offera');
    const driver = await newDriver(company, 'Sami');
    const service = await newService(company);
    const offer = await assign(company, service, driver);
    await drainOutbox();

    const detail = await driver.agent.get(`/api/v1/driver/offers/${offer}`);
    expectStatus(detail, 200);
    expect(detail.body.data.open).toBe(true);
    const listed = await driver.agent.get('/api/v1/driver/services?active=1');
    const job = await driver.agent.get(`/api/v1/driver/services/${service.id}`);
    for (const res of [detail, listed, job]) {
      expect(JSON.stringify(res.body)).not.toContain('Karim');
      expect(JSON.stringify(res.body)).not.toContain('+97155');
    }
    const [item] = await inbox(driver.agent);
    expect(item).toMatchObject({ type: 'dispatch.offered', category: 'dispatch', destination: { kind: 'offer', id: offer } });

    expectStatus(await respond(driver, offer, { decision: 'accepted' }), 200);
    expectStatus(await respond(driver, offer, { decision: 'accepted' }), 200);
    expect((await respond(driver, offer, { decision: 'rejected', reason: 'Too far' })).status).toBe(409);
    expect((await serviceNow(company, service.id)).status).toBe('accepted');
    expect(JSON.stringify((await driver.agent.get(`/api/v1/driver/services/${service.id}`)).body)).toContain('Karim');

    const alert = await OfferAlert.findOne({ assignmentId: offer });
    expect(alert).toMatchObject({ state: 'closing', closeReason: 'accepted', seq: 1 });
    await drainOutbox();
    expect((await inbox(driver.agent))[0]!.readAt).not.toBeNull();
    expect((await inbox(company.owner)).filter(row => row.type === 'dispatch.accepted')).toHaveLength(1);
  });

  it('commits expiry when the driver answers too late', async () => {
    const company = await newCompany('offerb');
    const driver = await newDriver(company, 'Sami');
    const service = await newService(company);
    const offer = await assign(company, service, driver);
    await lapse(company, offer);

    const late = await respond(driver, offer, { decision: 'accepted' });
    expect(late.status).toBe(409);
    expect(late.body.error.details).toMatchObject({ closeReason: 'expired' });
    const after = await serviceNow(company, service.id);
    expect(after).toMatchObject({ status: 'pending_assignment', currentDriverId: null });
    await within(company, async () => {
      expect((await ServiceAssignment.findById(offer))!.state).toBe('expired');
      expect((await DriverProfile.findById(driver.id))!.liveServiceCount).toBe(0);
      expect(await ServiceEvent.countDocuments({ serviceId: service.id, type: 'offer_expired' })).toBe(1);
      expect(await expireOffer(offer)).toBe(false);
    });
    await drainOutbox();
    expect((await inbox(company.owner)).filter(row => row.type === 'dispatch.expired')).toHaveLength(1);
  });

  it('does not expire an offer early', async () => {
    const company = await newCompany('offerc');
    const driver = await newDriver(company, 'Sami');
    const offer = await assign(company, await newService(company), driver);
    expect(await within(company, () => expireOffer(offer))).toBe(false);
    expectStatus(await respond(driver, offer, { decision: 'accepted' }), 200);
  });

  it('settles accept, reject and expiry races exactly once', async () => {
    const company = await newCompany('offerd');
    const driver = await newDriver(company, 'Sami');
    for (let round = 0; round < 4; round += 1) {
      const service = await newService(company);
      const offer = await assign(company, service, driver);
      const results = await Promise.all([
        respond(driver, offer, { decision: 'accepted' }),
        respond(driver, offer, { decision: 'rejected', reason: 'Too far' }),
        respond(driver, offer, { decision: 'accepted' })
      ]);
      const assignment = await within(company, async () => ServiceAssignment.findById(offer));
      const winner = assignment!.state;
      expect(['accepted', 'rejected']).toContain(winner);
      expect(results[1]!.status === 200).toBe(winner === 'rejected');
      const now = await serviceNow(company, service.id);
      expect(now.status).toBe(winner === 'accepted' ? 'accepted' : 'pending_assignment');
      expect((await within(company, async () => DriverProfile.findById(driver.id)))!.liveServiceCount).toBe(winner === 'accepted' ? 1 : 0);
      if (winner === 'accepted') {
        expectStatus(await company.owner.post(`/api/v1/services/${service.id}/cancel`).send({ version: now.version, reason: 'Next round' }), 200);
      }
    }
  });

  it('reassigns atomically and never lets the previous driver accept', async () => {
    const company = await newCompany('offere');
    const first = await newDriver(company, 'Sami');
    const second = await newDriver(company, 'Omar');
    const service = await newService(company);
    const offer = await assign(company, service, first);
    const before = await serviceNow(company, service.id);

    const moved = await reassign(company, service.id, { driverId: second.id, version: before.version, reason: 'Closer driver' });
    expectStatus(moved, 200);
    await drainOutbox();
    const stale = await respond(first, offer, { decision: 'accepted' });
    expect(stale.status).toBe(409);
    expect(stale.body.error.message).toBe('This service was given to another driver');
    expect((await first.agent.get(`/api/v1/driver/services/${service.id}`)).status).toBe(404);
    expect(await openOffers(company, service.id)).toHaveLength(1);
    expect(await OfferAlert.findOne({ assignmentId: offer })).toMatchObject({ state: 'closing', closeReason: 'reassigned' });
    expectStatus(await respond(second, moved.body.data.id, { decision: 'accepted' }), 200);

    const after = await serviceNow(company, service.id);
    expect(after).toMatchObject({ status: 'accepted', currentDriverId: second.id });
    expect(after.version).toBe(before.version + 3);
    await within(company, async () => {
      const profiles = await DriverProfile.find({ _id: { $in: [first.id, second.id] } }).sort({ _id: 1 });
      expect(profiles.map(row => row.liveServiceCount)).toEqual([0, 1]);
    });
    expect((await inbox(first.agent)).map(row => row.type)).toContain('service.assignment_changed');
    expect((await inbox(second.agent)).map(row => row.type).filter(type => type !== 'shift.assigned')).toEqual(['dispatch.offered']);
  });

  it('moves tracking eligibility with an accepted job and refuses reassignment after travel starts', async () => {
    const company = await newCompany('offerf');
    const first = await newDriver(company, 'Sami');
    const second = await newDriver(company, 'Omar');
    const service = await newService(company);
    const offer = await assign(company, service, first);
    expectStatus(await respond(first, offer, { decision: 'accepted' }), 200);
    const tracking = async (driver: typeof first) => (await driver.agent.get('/api/v1/driver/tracking-state')).body.data;
    const whenActive = await tracking(first);
    const accepted = await serviceNow(company, service.id);
    const moved = await reassign(company, service.id, { driverId: second.id, version: accepted.version, reason: 'Vehicle problem' });
    expectStatus(moved, 200);
    expect(await tracking(first)).not.toEqual(whenActive);
    expect(await tracking(first)).toEqual(await tracking(second));

    expectStatus(await respond(second, moved.body.data.id, { decision: 'accepted' }), 200);
    const live = await serviceNow(company, service.id);
    expectStatus(await second.agent.post(`/api/v1/driver/services/${service.id}/advance`).send({ to: 'en_route', version: live.version }), 200);
    const refused = await reassign(company, service.id, { driverId: first.id, version: live.version + 1, reason: 'Too late' });
    expect(refused.status).toBe(409);
    expect((await serviceNow(company, service.id)).currentDriverId).toBe(second.id);
  });

  it('keeps the previous assignment when the new driver cannot take the job', async () => {
    const company = await newCompany('offerg');
    const first = await newDriver(company, 'Sami');
    const second = await newDriver(company, 'Omar');
    const other = await newCompany('offerh');
    const foreign = await newDriver(other, 'Zaid');
    const service = await newService(company);
    const offer = await assign(company, service, first);
    const { version } = await serviceNow(company, service.id);
    expectStatus(await company.owner.patch(`/api/v1/drivers/${second.id}/dispatchable`).send({ dispatchable: false }), 200);

    for (const driverId of [second.id, foreign.id]) {
      expect((await reassign(company, service.id, { driverId, version, reason: 'Try' })).status).toBeGreaterThanOrEqual(400);
    }
    expect((await reassign(company, service.id, { driverId: second.id, version: version - 1, reason: 'Old screen' })).body.error.code).toBe('STALE_VERSION');
    expect((await reassign(other, service.id, { driverId: foreign.id, version, reason: 'Other company' })).status).toBe(404);
    expect((await foreign.agent.get(`/api/v1/driver/offers/${offer}`)).status).toBe(404);
    expect((await second.agent.post(`/api/v1/services/${service.id}/reassign`).set('Idempotency-Key', 'x').send({ driverId: second.id, version, reason: 'x' })).status).toBe(403);
    expect((await serviceNow(company, service.id)).version).toBe(version);
    expectStatus(await respond(first, offer, { decision: 'accepted' }), 200);
  });

  it('allows one winner when accept and two reassignments arrive together', async () => {
    const company = await newCompany('offeri');
    const first = await newDriver(company, 'Sami');
    const second = await newDriver(company, 'Omar');
    const third = await newDriver(company, 'Zaid');
    const service = await newService(company);
    const offer = await assign(company, service, first);
    const { version } = await serviceNow(company, service.id);
    const [accepted, toSecond, toThird] = await Promise.all([
      respond(first, offer, { decision: 'accepted' }),
      reassign(company, service.id, { driverId: second.id, version, reason: 'A' }),
      reassign(company, service.id, { driverId: third.id, version, reason: 'B' })
    ]);
    expect([accepted, toSecond, toThird].filter(res => res!.status === 200)).toHaveLength(1);
    const open = await openOffers(company, service.id);
    expect(open).toHaveLength(1);
    const now = await serviceNow(company, service.id);
    expect(now.currentAssignmentId ?? String(open[0]!._id)).toBe(String(open[0]!._id));
    const live = await within(company, async () => DriverProfile.find({}).select('liveServiceCount'));
    expect(live.reduce((sum, row) => sum + row.liveServiceCount, 0)).toBe(1);
  });

  it('closes the alert on cancellation and withdraws offers from a suspended driver', async () => {
    const company = await newCompany('offerj');
    const driver = await newDriver(company, 'Sami');
    const cancelled = await newService(company);
    const offer = await assign(company, cancelled, driver);
    const { version } = await serviceNow(company, cancelled.id);
    expectStatus(await company.owner.post(`/api/v1/services/${cancelled.id}/cancel`).send({ version, reason: 'Customer left' }), 200);
    expect((await respond(driver, offer, { decision: 'accepted' })).body.error.message).toBe('This service was cancelled');
    expect(await OfferAlert.findOne({ assignmentId: offer })).toMatchObject({ state: 'closing', closeReason: 'cancelled' });
    await drainOutbox();
    expect((await inbox(driver.agent)).map(row => row.type)).toContain('service.cancelled');

    const waiting = await newService(company);
    const second = await assign(company, waiting, driver);
    expectStatus(await company.owner.post(`/api/v1/users/${driver.userId}/status`).send({ status: 'suspended' }), 200);
    expect(await OfferAlert.findOne({ assignmentId: second })).toMatchObject({ closeReason: 'driver_unavailable' });
    expect(await serviceNow(company, waiting.id)).toMatchObject({ status: 'pending_assignment', currentDriverId: null });
    expect(await within(company, async () => ServiceJob.countDocuments({ status: 'assigned' }))).toBe(0);
  });
});
