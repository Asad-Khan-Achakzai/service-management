import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { createPlatformUser } from '../src/modules/access/company-admin';
import { Role } from '../src/modules/access/models';
import { runWithTenant } from '../src/core/db/tenant-context';
import { backfillAttendanceSessionFields, backfillShiftAssignments, migrateManagerSchedulePermission, reopenStandingMigrationAssignments, runAttendanceMigrations } from '../src/modules/ops/attendance-migrate';
import { AttendanceSession, EmployeeShiftAssignment, ScheduleEntry, Shift } from '../src/modules/ops/models';
import { checkInWithSelfie } from './helpers';
import { Types } from 'mongoose';

const app = createApp();
const PASSWORD = 'correct-horse-1';

function expectStatus(res: { status: number; body: unknown }, status: number): void {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
}

async function login(identifier: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/v1/auth/login').send({ email: identifier, password: PASSWORD });
  expectStatus(res, 200);
  return agent;
}

async function ownerOf(slug: string) {
  await createPlatformUser({ name: 'Platform', email: `platform-${slug}@example.com`, password: PASSWORD });
  const platform = await login(`platform-${slug}@example.com`);
  const created = await platform.post('/api/v1/platform/companies').send({
    legalName: `${slug} LLC`,
    tradingName: slug,
    slug,
    owner: { name: 'Olivia Owner', email: `owner@${slug}.test`, password: PASSWORD }
  });
  expectStatus(created, 201);
  return { owner: await login(`owner@${slug}.test`), companyId: created.body.data.id as string };
}

async function inviteManager(owner: Awaited<ReturnType<typeof login>>, slug: string) {
  const roles = await owner.get('/api/v1/roles');
  const managerRole = roles.body.data.find((role: { name: string }) => role.name === 'Manager');
  const invite = await owner.post('/api/v1/invitations').send({ name: 'Mia Manager', email: `mia@${slug}.test`, roleId: managerRole.id });
  expectStatus(invite, 201);
  expectStatus(await request(app).post('/api/v1/auth/invitations/accept').send({ token: invite.body.data.devToken, name: 'Mia Manager', password: PASSWORD }), 200);
  return { manager: await login(`mia@${slug}.test`), role: managerRole };
}

describe('attendance phase 2', () => {
  it('creates a shift, assigns many employees, and rejects overlap and overnight conflicts', async () => {
    const { owner } = await ownerOf('att-p2-assign');
    const first = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'One', email: 'one@att-p2-assign.test', password: PASSWORD, phone: '+971500001001' });
    const second = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Two', email: 'two@att-p2-assign.test', password: PASSWORD, phone: '+971500001002' });
    expectStatus(first, 201);
    expectStatus(second, 201);
    const day = await owner.post('/api/v1/shifts').send({ name: 'Day', startMinutes: 8 * 60, endMinutes: 17 * 60, graceMinutes: 10 });
    const night = await owner.post('/api/v1/shifts').send({ name: 'Night', startMinutes: 22 * 60, endMinutes: 6 * 60, graceMinutes: 10 });
    const early = await owner.post('/api/v1/shifts').send({ name: 'Early', startMinutes: 5 * 60, endMinutes: 14 * 60, graceMinutes: 0 });
    expectStatus(day, 201);
    expectStatus(night, 201);
    expectStatus(early, 201);

    const assigned = await owner.post('/api/v1/shift-assignments').send({
      shiftId: day.body.data.id,
      employeeIds: [first.body.data.employeeId, second.body.data.employeeId],
      workingDays: [0, 1, 2, 3, 4],
      effectiveFrom: '2026-12-01'
    });
    expectStatus(assigned, 201);
    expect(assigned.body.data.assignments).toHaveLength(2);

    const overlap = await owner.post('/api/v1/shift-assignments').send({
      shiftId: night.body.data.id,
      employeeIds: [first.body.data.employeeId],
      workingDays: [0, 1, 2, 3, 4],
      effectiveFrom: '2026-12-15'
    });
    expectStatus(overlap, 422);

    const listed = await owner.get('/api/v1/shift-assignments');
    expectStatus(listed, 200);
    expect(listed.body.data).toHaveLength(2);

    const nightOnly = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Night One', email: 'night@att-p2-assign.test', password: PASSWORD, phone: '+971500001003' });
    expectStatus(nightOnly, 201);
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: night.body.data.id,
      employeeIds: [nightOnly.body.data.employeeId],
      workingDays: [1],
      effectiveFrom: '2026-12-07',
      effectiveTo: '2026-12-07'
    }), 201);
    const overnightConflict = await owner.post('/api/v1/shift-assignments').send({
      shiftId: early.body.data.id,
      employeeIds: [nightOnly.body.data.employeeId],
      workingDays: [2],
      effectiveFrom: '2026-12-08',
      effectiveTo: '2026-12-08'
    });
    expectStatus(overnightConflict, 422);
  });

  it('serializes concurrent overlapping assignment writes and keeps old attendance after reassignment', async () => {
    const { owner } = await ownerOf('att-p2-race');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Race', email: 'race@att-p2-race.test', password: PASSWORD, phone: '+971500001101' });
    const racer = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Writer', email: 'writer@att-p2-race.test', password: PASSWORD, phone: '+971500001102' });
    expectStatus(driver, 201);
    expectStatus(racer, 201);
    const day = await owner.post('/api/v1/shifts').send({ name: 'Day', startMinutes: 0, endMinutes: 23 * 60 + 59, graceMinutes: 0 });
    const other = await owner.post('/api/v1/shifts').send({ name: 'Other', startMinutes: 9 * 60, endMinutes: 18 * 60, graceMinutes: 10 });
    expectStatus(day, 201);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    expectStatus(await owner.post('/api/v1/shift-assignments').send({ shiftId: day.body.data.id, employeeIds: [driver.body.data.employeeId], workingDays: [0, 1, 2, 3, 4, 5, 6], effectiveFrom: '2020-01-01' }), 201);
    const worker = await login('race@att-p2-race.test');
    const checked = await checkInWithSelfie(worker);
    expectStatus(checked, 201);
    const before = await owner.get('/api/v1/attendance');
    const snapshotLate = before.body.data[0].lateMinutes;

    const [one, two] = await Promise.all([
      owner.post('/api/v1/shift-assignments').send({ shiftId: day.body.data.id, employeeIds: [racer.body.data.employeeId], workingDays: [0, 1, 2, 3, 4, 5, 6], effectiveFrom: '2026-12-01' }),
      owner.post('/api/v1/shift-assignments').send({ shiftId: other.body.data.id, employeeIds: [racer.body.data.employeeId], workingDays: [0, 1, 2, 3, 4, 5, 6], effectiveFrom: '2026-12-01' })
    ]);
    const statuses = [one.status, two.status].sort();
    expect(statuses[0]).toBe(201);
    expect(statuses[1]).toBe(422);

    const current = (await owner.get('/api/v1/shift-assignments')).body.data.find((row: { current: boolean; employeeId: string }) => row.current && row.employeeId === driver.body.data.employeeId);
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: other.body.data.id,
      employeeIds: [driver.body.data.employeeId],
      workingDays: [0, 1, 2, 3, 4, 5, 6],
      effectiveFrom: today,
      endPrevious: true
    }), 201);
    const after = await owner.get('/api/v1/attendance');
    expect(after.body.data[0].lateMinutes).toBe(snapshotLate);
    expect(after.body.data[0].open).toBe(true);
    expect(current).toBeTruthy();
  });

  it('rejects new assignment after deactivation and leaves an open session snapshot unchanged after a time edit', async () => {
    const { owner } = await ownerOf('att-p2-edit');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Edit', email: 'edit@att-p2-edit.test', password: PASSWORD, phone: '+971500001201' });
    const other = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Later', email: 'later@att-p2-edit.test', password: PASSWORD, phone: '+971500001202' });
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const shift = await owner.post('/api/v1/shifts').send({ name: 'Day', startMinutes: 0, endMinutes: 23 * 60 + 59, graceMinutes: 0 });
    expectStatus(shift, 201);
    expectStatus(await owner.post('/api/v1/shift-assignments').send({
      shiftId: shift.body.data.id,
      employeeIds: [driver.body.data.employeeId],
      workingDays: [0, 1, 2, 3, 4, 5, 6],
      effectiveFrom: today
    }), 201);
    const worker = await login('edit@att-p2-edit.test');
    expectStatus(await checkInWithSelfie(worker), 201);
    expectStatus(await owner.patch(`/api/v1/shifts/${shift.body.data.id}`).send({ startMinutes: 60, effectiveDate: today }), 200);
    const session = await owner.get('/api/v1/attendance');
    expect(session.body.data[0].open).toBe(true);
    expect(session.body.data[0].shiftSnapshot.startMinutes).toBe(0);

    expectStatus(await owner.post(`/api/v1/shifts/${shift.body.data.id}/deactivate`).send({ effectiveDate: today }), 200);
    const blocked = await owner.post('/api/v1/shift-assignments').send({
      shiftId: shift.body.data.id,
      employeeIds: [other.body.data.employeeId],
      workingDays: [0, 1, 2, 3, 4, 5, 6],
      effectiveFrom: today
    });
    expectStatus(blocked, 422);
    const stillOpen = await owner.get('/api/v1/attendance');
    expect(stillOpen.body.data[0].open).toBe(true);
  });

  it('removes schedules.manage only from system Manager roles and blocks managers and drivers from writing shifts', async () => {
    const { owner, companyId } = await ownerOf('att-p2-perm');
    const { manager, role } = await inviteManager(owner, 'att-p2-perm');
    expect(role.permissionKeys).not.toContain('schedules.manage');
    expectStatus(await manager.post('/api/v1/shifts').send({ name: 'Nope', startMinutes: 480, endMinutes: 960 }), 403);
    expectStatus(await manager.get('/api/v1/shifts'), 200);

    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Drv', email: 'drv@att-p2-perm.test', password: PASSWORD, phone: '+971500001301' });
    expectStatus(driver, 201);
    const worker = await login('drv@att-p2-perm.test');
    expectStatus(await worker.post('/api/v1/shift-assignments').send({ shiftId: 'x', employeeIds: [driver.body.data.employeeId], effectiveFrom: '2026-12-01' }), 403);

    await runWithTenant({ companyId: new Types.ObjectId(companyId), actor: { type: 'system', label: 'test' } }, async () => {
      await Role.updateOne({ name: 'Manager', isSystemTemplate: true }, { $addToSet: { permissionKeys: 'schedules.manage' } });
      await Role.create({ name: 'Custom Desk', permissionKeys: ['schedules.manage', 'attendance.view'], rank: 40, assignableRoleIds: [], isOwnerRole: false, isSystemTemplate: false });
    });
    const first = await migrateManagerSchedulePermission();
    expect(first.affected.some(row => row.companySlug === 'att-p2-perm' && row.roleName === 'Manager')).toBe(true);
    const second = await migrateManagerSchedulePermission();
    expect(second.affected.some(row => row.companySlug === 'att-p2-perm')).toBe(false);
    await runWithTenant({ companyId: new Types.ObjectId(companyId), actor: { type: 'system', label: 'test' } }, async () => {
      const managerRole = await Role.findOne({ name: 'Manager', isSystemTemplate: true });
      const admin = await Role.findOne({ isOwnerRole: true });
      const custom = await Role.findOne({ name: 'Custom Desk' });
      expect(managerRole?.permissionKeys).not.toContain('schedules.manage');
      expect(admin?.permissionKeys).toContain('schedules.manage');
      expect(custom?.permissionKeys).toContain('schedules.manage');
    });
    const report = await runAttendanceMigrations();
    expect(report).toBeTruthy();
  });

  it('seeds standing assignments as open-ended and maps historical session fields without rewriting late minutes', async () => {
    const { owner, companyId } = await ownerOf('att-p2-backfill');
    const driver = await owner.post('/api/v1/drivers').set('Idempotency-Key', `drv-${Date.now()}-${Math.random().toString(16).slice(2)}`).send({ name: 'Seed', email: 'seed@att-p2-backfill.test', password: PASSWORD, phone: '+971500001401' });
    expectStatus(driver, 201);
    await runWithTenant({ companyId: new Types.ObjectId(companyId), actor: { type: 'system', label: 'test' } }, async () => {
      const shift = await Shift.create({ name: 'Legacy', startMinutes: 480, endMinutes: 1020, graceMinutes: 10, active: true });
      await ScheduleEntry.create({
        employeeId: driver.body.data.employeeId,
        date: '2026-12-18',
        shiftId: shift._id,
        shiftSnapshot: { name: 'Legacy', startMinutes: 480, endMinutes: 1020, graceMinutes: 10 }
      });
      await AttendanceSession.collection.insertOne({
        companyId: new Types.ObjectId(companyId),
        employeeId: new Types.ObjectId(driver.body.data.employeeId),
        date: '2026-12-18',
        open: true,
        checkInAt: new Date('2026-12-18T05:00:00.000Z'),
        lateMinutes: 12,
        result: 'late'
      });
    });
    const seeded = await backfillShiftAssignments();
    expect(seeded.seeded).toBeGreaterThan(0);
    await runWithTenant({ companyId: new Types.ObjectId(companyId), actor: { type: 'system', label: 'test' } }, async () => {
      const assignment = await EmployeeShiftAssignment.findOne({ employeeId: driver.body.data.employeeId });
      expect(assignment?.effectiveTo ?? null).toBeNull();
      await EmployeeShiftAssignment.updateOne({ _id: assignment?._id }, { $set: { effectiveTo: '2026-12-18' } });
    });
    const repaired = await reopenStandingMigrationAssignments();
    expect(repaired.reopened).toBeGreaterThan(0);
    const fields = await backfillAttendanceSessionFields();
    expect(fields.updated).toBeGreaterThan(0);
    await runWithTenant({ companyId: new Types.ObjectId(companyId), actor: { type: 'system', label: 'test' } }, async () => {
      const assignment = await EmployeeShiftAssignment.findOne({ employeeId: driver.body.data.employeeId });
      const session = await AttendanceSession.findOne({ employeeId: driver.body.data.employeeId });
      expect(assignment?.effectiveTo ?? null).toBeNull();
      expect(session?.lateMinutes).toBe(12);
      expect(session?.punctuality).toBe('late');
      expect(session?.lifecycle).toBe('open');
      expect(session?.shiftSnapshot ?? null).toBeNull();
    });
  });
});
