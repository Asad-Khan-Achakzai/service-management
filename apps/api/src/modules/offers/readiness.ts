import type { ClientSession, Types } from 'mongoose';
import { driverReadiness, type ReadinessResult } from '@vsp/shared';
import { config } from '../../config/env';
import { requireTenantContext } from '../../core/db/tenant-context';
import { AppError } from '../../core/errors';
import { sendableDevices } from '../notifications/devices';
import { DriverProfile, Employee } from '../ops/models';
import { companyPolicies } from '../ops/master';

const iso = (value: Date | null) => (value ? value.getTime() : 0);

/** Whether each driver's phone can receive urgent alerts. Null while alerts are switched off. */
export async function readinessForDrivers(driverIds: Types.ObjectId[], session: ClientSession | null = null): Promise<Map<string, ReadinessResult>> {
  const result = new Map<string, ReadinessResult>();
  if (!config.offerAlertsEnabled || !driverIds.length) return result;
  const profiles = await DriverProfile.find({ _id: { $in: driverIds } }).select('employeeId').session(session);
  const employees = await Employee.find({ _id: { $in: profiles.map(row => row.employeeId) } }).select('userId').session(session);
  const userByEmployee = new Map(employees.map(row => [String(row._id), row.userId ? String(row.userId) : null]));
  const userIds = [...userByEmployee.values()].filter((id): id is string => Boolean(id));
  const devices = await sendableDevices(requireTenantContext().companyId, userIds, session);
  const now = new Date();
  for (const profile of profiles) {
    const userId = userByEmployee.get(String(profile.employeeId)) ?? null;
    result.set(
      String(profile._id),
      userId
        ? driverReadiness(
            devices
              .filter(device => device.userId === userId)
              .map(device => ({
                platform: device.platform,
                capabilities: device.capabilities,
                testConfirmedAt: device.testConfirmedAt,
                lastEvidenceAt: new Date(Math.max(iso(device.lastSeenAt), iso(device.lastReceiptAt)))
              })),
            now
          )
        : { state: 'unavailable', reasons: ['no_login'] }
    );
  }
  return result;
}

/**
 * Apply the company's alert policy. Only `unavailable` can block. A phone that has simply
 * not been seen lately may still receive the alert. Returns true when the rule was overridden.
 */
export async function assertDriverAlertable(session: ClientSession, driverId: Types.ObjectId, policy: 'warn' | 'block', overrideReason: string | undefined, canOverride: boolean): Promise<boolean> {
  if (policy !== 'block' || !config.offerAlertsEnabled) return false;
  const readiness = (await readinessForDrivers([driverId], session)).get(String(driverId));
  if (readiness?.state !== 'unavailable') return false;
  if (canOverride && overrideReason?.trim()) return true;
  throw new AppError('BUSINESS_RULE', 'This driver cannot receive urgent alerts', { details: { reason: 'driver_unreachable', readiness, canOverride } });
}

export async function dispatchReadiness(): Promise<unknown> {
  const [policies, profiles] = await Promise.all([companyPolicies(), DriverProfile.find({ dispatchable: true }).select('_id').limit(500)]);
  const readiness = await readinessForDrivers(profiles.map(row => row._id as Types.ObjectId));
  return {
    alertsEnabled: config.offerAlertsEnabled,
    policy: policies.driverAlertPolicy,
    drivers: [...readiness].map(([driverId, value]) => ({ driverId, ...value }))
  };
}
