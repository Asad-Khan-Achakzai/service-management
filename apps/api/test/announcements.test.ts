import { describe, expect, it } from 'vitest';
import { drainOutbox } from '../src/core/outbox/relay';
import { processOneJob } from '../src/core/queue/worker';
import { Announcement } from '../src/modules/notifications/models';
import { runAsSystem } from '../src/core/db/tenant-context';
import { expectStatus, inbox, newCompany, newDriver, unique } from './dispatch-fixture';

async function drainJobs() {
  for (let guard = 0; guard < 20 && (await processOneJob()); guard += 1);
}

describe('announcements and delivery health', () => {
  it('publishes once to the frozen audience, refuses edits, and hides items on withdraw', async () => {
    const company = await newCompany('ann-a');
    const other = await newCompany('ann-b');
    const driver = await newDriver(company, 'Sami');

    expectStatus(await driver.agent.get('/api/v1/announcements'), 403);
    expectStatus(await driver.agent.get('/api/v1/notifications/health'), 403);

    const draft = await company.owner.post('/api/v1/announcements').send({
      title: 'Depot closed',
      body: 'The depot closes at 6.',
      audience: { kind: 'all' }
    });
    expectStatus(draft, 201);
    expectStatus(await company.owner.patch(`/api/v1/announcements/${draft.body.data.id}`).send({
      title: 'Depot closed early',
      body: 'The depot closes at 5.',
      audience: { kind: 'all' }
    }), 200);

    expectStatus(await company.owner.post(`/api/v1/announcements/${draft.body.data.id}/publish`).send({}), 200);
    expectStatus(await company.owner.patch(`/api/v1/announcements/${draft.body.data.id}`).send({
      title: 'Changed',
      body: 'Nope',
      audience: { kind: 'all' }
    }), 422);

    await drainJobs();
    await drainOutbox();
    await drainJobs();
    await drainOutbox();

    expect((await inbox(company.owner)).some(row => row.type === 'announcement.published')).toBe(true);
    expect((await inbox(driver.agent)).some(row => row.type === 'announcement.published')).toBe(true);
    expect((await inbox(other.owner)).some(row => row.type === 'announcement.published')).toBe(false);

    await drainJobs();
    await drainOutbox();
    expect((await inbox(driver.agent)).filter(row => row.type === 'announcement.published')).toHaveLength(1);

    const health = await company.owner.get('/api/v1/notifications/health');
    expectStatus(health, 200);
    expect(health.body.data.inbox.created).toBeGreaterThan(0);
    expect(JSON.stringify(health.body)).not.toMatch(/ExponentPushToken|password|expoPushToken/i);

    expectStatus(await company.owner.post(`/api/v1/announcements/${draft.body.data.id}/withdraw`).send({}), 200);
    expect((await inbox(driver.agent)).some(row => row.type === 'announcement.published')).toBe(false);
  });

  it('resumes fan-out from the saved cursor without duplicating inbox rows', async () => {
    const company = await newCompany('ann-c');
    const driver = await newDriver(company, 'Sami');
    const draft = await company.owner.post('/api/v1/announcements').send({
      title: unique('Notice'),
      body: 'Please read this.',
      audience: { kind: 'all' }
    });
    expectStatus(draft, 201);
    expectStatus(await company.owner.post(`/api/v1/announcements/${draft.body.data.id}/publish`).send({}), 200);
    await drainJobs();
    await drainOutbox();
    const first = (await inbox(driver.agent)).filter(row => row.type === 'announcement.published').length;
    await runAsSystem(company.companyId, 'test', async () => {
      await Announcement.updateOne({ _id: draft.body.data.id }, { $set: { status: 'publishing', fanoutCursor: 0 } });
    });
    const { fanoutAnnouncementForTest } = await import('../src/modules/notifications/announcements');
    await runAsSystem(company.companyId, 'test', () => fanoutAnnouncementForTest(draft.body.data.id, 0));
    await drainOutbox();
    expect((await inbox(driver.agent)).filter(row => row.type === 'announcement.published')).toHaveLength(first);
  });
});
