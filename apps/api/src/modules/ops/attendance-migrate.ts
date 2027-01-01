import { Schema, Types } from 'mongoose';
import { globalModel } from '../../core/db/tenant-plugin';
import { runAsSystem } from '../../core/db/tenant-context';
import { logger } from '../../core/logger';
import { Company, Role } from '../access/models';
import { AttendanceSession, Employee, EmployeeShiftAssignment, ScheduleEntry, Shift } from './models';
import { addDays } from './shifts';

interface MigrationDoc {
  key: string;
  appliedAt: Date;
  report: unknown;
}

const migrationSchema = new Schema<MigrationDoc>(
  {
    key: { type: String, required: true, unique: true },
    appliedAt: { type: Date, required: true },
    report: { type: Schema.Types.Mixed, required: true }
  },
  { collection: 'schema_migrations' }
);

export const SchemaMigration = globalModel<MigrationDoc>('SchemaMigration', migrationSchema);

export interface ManagerPermissionMigrationReport {
  affected: Array<{ companyId: string; companySlug: string; roleId: string; roleName: string }>;
}

export async function migrateManagerSchedulePermission(): Promise<ManagerPermissionMigrationReport> {
  const companies = await Company.find({}).select('_id slug');
  const affected: ManagerPermissionMigrationReport['affected'] = [];
  for (const company of companies) {
    await runAsSystem(company._id, 'migrate.manager.schedules', async () => {
      const roles = await Role.find({ name: 'Manager', isSystemTemplate: true, isOwnerRole: false });
      for (const role of roles) {
        if (!role.permissionKeys.includes('schedules.manage')) continue;
        role.permissionKeys = role.permissionKeys.filter(key => key !== 'schedules.manage');
        await role.save();
        affected.push({
          companyId: String(company._id),
          companySlug: company.slug,
          roleId: String(role._id),
          roleName: role.name
        });
      }
    });
  }
  return { affected };
}

export async function backfillShiftAssignments(): Promise<{ seeded: number; conflicts: Array<{ companyId: string; employeeId: string; reason: string }> }> {
  const companies = await Company.find({}).select('_id');
  let seeded = 0;
  const conflicts: Array<{ companyId: string; employeeId: string; reason: string }> = [];
  for (const company of companies) {
    await runAsSystem(company._id, 'migrate.shift.assignments', async () => {
      await Employee.updateMany({ shiftAssignmentVersion: { $exists: false } }, { $set: { shiftAssignmentVersion: 0 } });
      const employees = await Employee.find({}).select('_id');
      for (const employee of employees) {
        const existing = await EmployeeShiftAssignment.countDocuments({ employeeId: employee._id });
        if (existing) continue;
        const rows = await ScheduleEntry.find({ employeeId: employee._id }).sort({ date: 1 });
        if (!rows.length) continue;
        const shiftIds = [...new Set(rows.map(row => String(row.shiftId)))];
        if (shiftIds.length !== 1) {
          conflicts.push({ companyId: String(company._id), employeeId: String(employee._id), reason: 'multiple_shifts' });
          continue;
        }
        const shift = await Shift.findById(shiftIds[0]);
        if (!shift) {
          conflicts.push({ companyId: String(company._id), employeeId: String(employee._id), reason: 'missing_shift' });
          continue;
        }
        const dates = rows.map(row => row.date).sort();
        await EmployeeShiftAssignment.create({
          employeeId: employee._id,
          shiftId: shift._id,
          workingDays: [0, 1, 2, 3, 4, 5, 6],
          effectiveFrom: dates[0],
          effectiveTo: null,
          assignedBy: 'migration',
          cancelled: false
        });
        seeded += 1;
      }
    });
  }
  return { seeded, conflicts };
}

export async function reopenStandingMigrationAssignments(): Promise<{ reopened: number }> {
  const companies = await Company.find({}).select('_id');
  let reopened = 0;
  for (const company of companies) {
    await runAsSystem(company._id, 'migrate.shift.assignments.standing', async () => {
      const rows = await EmployeeShiftAssignment.find({ assignedBy: 'migration', effectiveTo: { $ne: null }, cancelled: false });
      for (const row of rows) {
        const later = await EmployeeShiftAssignment.findOne({
          employeeId: row.employeeId,
          _id: { $ne: row._id },
          cancelled: false,
          effectiveFrom: { $gt: row.effectiveFrom }
        });
        if (later) continue;
        row.effectiveTo = null;
        await row.save();
        reopened += 1;
      }
    });
  }
  return { reopened };
}

export async function backfillAttendanceSessionFields(): Promise<{ updated: number }> {
  const companies = await Company.find({}).select('_id');
  let updated = 0;
  for (const company of companies) {
    await runAsSystem(company._id, 'migrate.attendance.session.fields', async () => {
      const rows = await AttendanceSession.find({
        $or: [{ lifecycle: { $exists: false } }, { punctuality: { $exists: false } }, { hoursStatus: { $exists: false } }]
      });
      for (const row of rows) {
        const lifecycle = row.open ? 'open' : 'closed';
        const punctuality = (row.lateMinutes ?? 0) > 0 || row.result === 'late' ? 'late' : 'on_time';
        const hoursStatus = row.checkOutAt ? 'confirmed' : 'unconfirmed';
        await AttendanceSession.updateOne(
          { _id: row._id },
          { $set: { lifecycle, punctuality, hoursStatus, departure: row.checkOutAt ? 'on_time' : 'none' } }
        );
        updated += 1;
      }
    });
  }
  return { updated };
}

async function applyOnce<T>(key: string, run: () => Promise<T>): Promise<T> {
  const existing = await SchemaMigration.findOne({ key });
  if (existing) return existing.report as T;
  const report = await run();
  await SchemaMigration.create({ key, appliedAt: new Date(), report });
  return report;
}

export async function runAttendanceMigrations(): Promise<unknown> {
  const permissionReport = await applyOnce('2026-12-manager-schedules-manage', migrateManagerSchedulePermission);
  const assignmentReport = await applyOnce('2026-12-shift-assignment-backfill', backfillShiftAssignments);
  const standingRepairReport = await applyOnce('2026-12-shift-assignment-standing-repair', reopenStandingMigrationAssignments);
  const sessionFieldReport = await applyOnce('2026-12-attendance-session-fields', backfillAttendanceSessionFields);
  logger.info({ permissionReport, assignmentReport, standingRepairReport, sessionFieldReport }, 'attendance migrations applied');
  return { permissionReport, assignmentReport, standingRepairReport, sessionFieldReport };
}

export async function ensureAttendanceIndexes(): Promise<void> {
  await Shift.syncIndexes();
  await EmployeeShiftAssignment.syncIndexes();
}

void Types;
void addDays;
