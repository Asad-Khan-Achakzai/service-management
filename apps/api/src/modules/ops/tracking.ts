import { randomUUID } from 'node:crypto';
import { Types, type ClientSession } from 'mongoose';
import { ServiceStatus, derivePresence, haversineKm } from '@vsp/shared';
import { AppError, isDuplicateKeyError } from '../../core/errors';
import { requireTenantContext } from '../../core/db/tenant-context';
import { withTransaction } from '../../core/db/transaction';
import { writeAudit } from '../../core/audit/audit';
import { writeOutbox } from '../../core/outbox/outbox';
import { companyPolicies } from './master';
import {
  DriverLiveState,
  DriverProfile,
  DriverTrackingSession,
  Employee,
  FleetVehicle,
  LocationHistory,
  ServiceJob,
  type DriverTrackingSessionDoc,
  type TrackingMembershipInterval
} from './models';

export const ACTIVE_TRACKING_STATUSES = [
  ServiceStatus.Accepted,
  ServiceStatus.EnRoute,
  ServiceStatus.Arrived,
  ServiceStatus.InProgress
] as const;

const WORK_STATE_RANK: Record<string, number> = {
  [ServiceStatus.InProgress]: 4,
  [ServiceStatus.Arrived]: 3,
  [ServiceStatus.EnRoute]: 2,
  [ServiceStatus.Accepted]: 1
};

const LIVE_ACCURACY_EN_ROUTE = 80;
const HISTORY_ACCURACY = 150;
const TELEPORT_SPEED_MPS = 45;
const TELEPORT_DISTANCE_M = 200;
const MAX_FUTURE_MS = 2 * 60 * 1000;
const DELAYED_AFTER_MS = 60 * 1000;

export interface HeartbeatPointInput {
  lat?: number;
  lng?: number;
  accuracy?: number;
  heading?: number;
  speed?: number;
  recordedAt?: string;
  sequence?: number;
  clientPointId?: string;
  source?: string;
  deviceId?: string;
  deviceHealth?: string;
}

function companyId(): Types.ObjectId {
  return requireTenantContext().companyId;
}

export function isActiveTrackingStatus(status: string): boolean {
  return (ACTIVE_TRACKING_STATUSES as readonly string[]).includes(status);
}

function workStateFromServices(services: { status: string }[]): string {
  let best = 'none';
  let rank = 0;
  for (const service of services) {
    const next = WORK_STATE_RANK[service.status] ?? 0;
    if (next > rank) {
      rank = next;
      best = service.status === ServiceStatus.InProgress ? 'busy' : service.status === ServiceStatus.Accepted ? 'assigned' : service.status;
    }
  }
  return best;
}

function samplingPolicy(services: { status: string }[]) {
  const enRoute = services.some(service => service.status === ServiceStatus.EnRoute);
  if (enRoute) {
    return {
      mode: 'service',
      accuracy: 'high',
      timeIntervalMs: 10_000,
      distanceIntervalM: 20,
      uploadMinGapMs: 8_000,
      liveAccuracyMeters: LIVE_ACCURACY_EN_ROUTE,
      historyAccuracyMeters: HISTORY_ACCURACY
    };
  }
  return {
    mode: 'service',
    accuracy: 'balanced',
    timeIntervalMs: 20_000,
    stationaryTimeIntervalMs: 45_000,
    distanceIntervalM: 25,
    uploadMinGapMs: 8_000,
    liveAccuracyMeters: 100,
    historyAccuracyMeters: HISTORY_ACCURACY
  };
}

async function publishTracking(session: ClientSession, driverId: string, payload: Record<string, unknown>): Promise<void> {
  await writeOutbox(session, [
    {
      companyId: companyId(),
      type: 'driver.tracking.updated',
      entity: { type: 'driver', id: driverId },
      payload,
      audience: { permission: 'tracking.view' }
    }
  ]);
}

async function activeServicesForDriver(driverId: Types.ObjectId | string, session?: ClientSession) {
  const query = ServiceJob.find({ currentDriverId: driverId, status: { $in: [...ACTIVE_TRACKING_STATUSES] } });
  if (session) query.session(session);
  return query;
}

function intervalOpen(interval: TrackingMembershipInterval, at: Date): boolean {
  const start = new Date(interval.startedAt).getTime();
  const end = interval.endedAt ? new Date(interval.endedAt).getTime() : null;
  const ts = at.getTime();
  return start <= ts && (end == null || ts < end);
}

export function serviceIdsAt(session: Pick<DriverTrackingSessionDoc, 'membershipIntervals'>, recordedAt: Date): string[] {
  return (session.membershipIntervals ?? [])
    .filter(interval => intervalOpen(interval, recordedAt))
    .map(interval => String(interval.serviceId));
}

function sessionContains(session: Pick<DriverTrackingSessionDoc, 'startedAt' | 'endedAt'>, recordedAt: Date): boolean {
  const start = new Date(session.startedAt).getTime();
  const end = session.endedAt ? new Date(session.endedAt).getTime() : null;
  const ts = recordedAt.getTime();
  return start <= ts && (end == null || ts <= end);
}

async function findSessionForRecordedAt(driverId: Types.ObjectId, recordedAt: Date, session?: ClientSession) {
  const query = DriverTrackingSession.find({ driverId }).sort({ startedAt: -1 });
  if (session) query.session(session);
  const rows = await query;
  return rows.find(row => sessionContains(row, recordedAt)) ?? null;
}

async function ensureOpenSession(session: ClientSession, driverId: Types.ObjectId, now: Date) {
  const existing = await DriverTrackingSession.findOne({ driverId, open: true }).session(session);
  if (existing) return existing;
  try {
    const created = await DriverTrackingSession.create(
      [
        {
          driverId,
          startedAt: now,
          endedAt: null,
          open: true,
          activeServiceIds: [],
          membershipIntervals: [],
          interruptions: [],
          deviceId: null
        }
      ],
      { session, ordered: true }
    );
    await writeAudit(session, {
      action: 'tracking.session_start',
      entityType: 'driver_tracking_session',
      entityId: String(created[0]!._id),
      after: { driverId: String(driverId) }
    });
    return created[0]!;
  } catch (err) {
    if (!isDuplicateKeyError(err)) throw err;
    const raced = await DriverTrackingSession.findOne({ driverId, open: true }).session(session);
    if (!raced) throw err;
    return raced;
  }
}

export async function recomputeDriverTracking(session: ClientSession, driverId: Types.ObjectId | string): Promise<void> {
  const id = typeof driverId === 'string' ? new Types.ObjectId(driverId) : driverId;
  const now = new Date();
  const active = await activeServicesForDriver(id, session);
  const open = await DriverTrackingSession.findOne({ driverId: id, open: true }).session(session);

  if (active.length === 0) {
    if (open) {
      const intervals = (open.membershipIntervals ?? []).map(interval =>
        interval.endedAt ? interval : { ...interval, endedAt: now }
      );
      await DriverTrackingSession.updateOne(
        { _id: open._id, open: true },
        { $set: { open: false, endedAt: now, activeServiceIds: [], membershipIntervals: intervals } },
        { session }
      );
      await writeAudit(session, {
        action: 'tracking.session_stop',
        entityType: 'driver_tracking_session',
        entityId: String(open._id),
        after: { driverId: String(id) }
      });
    }
    await DriverLiveState.updateOne(
      { driverId: id },
      {
        $set: {
          trackingSessionId: null,
          trackingMode: 'off',
          activeServiceIds: [],
          workState: 'none',
          currentServiceId: null
        }
      },
      { session, upsert: true }
    );
    await publishTracking(session, String(id), { driverId: String(id), trackingMode: 'off', activeServiceIds: [] });
    return;
  }

  const tracking = open ?? (await ensureOpenSession(session, id, now));
  const activeIds = active.map(service => service._id as Types.ObjectId);
  const activeIdSet = new Set(activeIds.map(String));
  const intervals: TrackingMembershipInterval[] = [...(tracking.membershipIntervals ?? [])];

  for (const interval of intervals) {
    if (!interval.endedAt && !activeIdSet.has(String(interval.serviceId))) {
      interval.endedAt = now;
    }
  }
  for (const service of active) {
    const alreadyOpen = intervals.some(interval => String(interval.serviceId) === String(service._id) && !interval.endedAt);
    if (!alreadyOpen) {
      intervals.push({ serviceId: service._id as Types.ObjectId, startedAt: now, endedAt: null });
    }
  }

  const workState = workStateFromServices(active);
  const current = [...active].sort((a, b) => (WORK_STATE_RANK[b.status] ?? 0) - (WORK_STATE_RANK[a.status] ?? 0))[0];

  await DriverTrackingSession.updateOne(
    { _id: tracking._id },
    { $set: { activeServiceIds: activeIds, membershipIntervals: intervals, open: true, endedAt: null } },
    { session }
  );
  await DriverLiveState.updateOne(
    { driverId: id },
    {
      $set: {
        trackingSessionId: tracking._id,
        trackingMode: 'service',
        activeServiceIds: activeIds,
        workState,
        currentServiceId: current?._id ?? null,
        serverHealth: 'ok'
      }
    },
    { session, upsert: true }
  );
  await publishTracking(session, String(id), {
    driverId: String(id),
    trackingMode: 'service',
    trackingSessionId: String(tracking._id),
    activeServiceIds: activeIds.map(String),
    workState
  });
}

export async function driverHasActiveService(userId: string): Promise<boolean> {
  const profile = await driverProfileForUser(userId);
  if (!profile) return false;
  const count = await ServiceJob.countDocuments({ currentDriverId: profile._id, status: { $in: [...ACTIVE_TRACKING_STATUSES] } });
  return count > 0;
}

async function driverProfileForUser(userId: string) {
  const employee = await Employee.findOne({ userId });
  if (!employee) return null;
  return DriverProfile.findOne({ employeeId: employee._id });
}

export async function trackingState(userId: string): Promise<unknown> {
  const profile = await driverProfileForUser(userId);
  if (!profile) throw AppError.notFound('No driver profile is linked to this login');
  const active = await activeServicesForDriver(profile._id as Types.ObjectId);
  const open = await DriverTrackingSession.findOne({ driverId: profile._id, open: true });
  if (active.length > 0 && !open) {
    await withTransaction(session => recomputeDriverTracking(session, profile._id as Types.ObjectId));
  }
  const session = await DriverTrackingSession.findOne({ driverId: profile._id, open: true });
  const rules = await companyPolicies();
  const openInterruption = (session?.interruptions ?? []).find(item => !item.endedAt) ?? null;
  return {
    trackingMode: active.length > 0 ? 'service' : 'off',
    trackingSessionId: session ? String(session._id) : null,
    interrupted: Boolean(openInterruption),
    interruptionReason: openInterruption?.reason ?? null,
    activeServices: active.map(service => ({
      id: String(service._id),
      reference: service.reference,
      status: service.status,
      location: service.location ?? null,
      destination: service.destination ?? null
    })),
    sampling: active.length > 0 ? samplingPolicy(active) : null,
    freshnessSeconds: rules.freshnessSeconds,
    offlineAfterSeconds: rules.offlineAfterSeconds
  };
}

async function closeOpenInterruptions(driverId: Types.ObjectId): Promise<void> {
  const open = await DriverTrackingSession.findOne({ driverId, open: true });
  if (!open) return;
  const interruptions = open.interruptions ?? [];
  if (!interruptions.some(item => !item.endedAt)) return;
  const now = new Date();
  await DriverTrackingSession.updateOne(
    { _id: open._id },
    { $set: { interruptions: interruptions.map(item => (item.endedAt ? item : { ...item, endedAt: now })) } }
  );
  await DriverLiveState.updateOne({ driverId }, { $set: { serverHealth: 'ok' } });
}

export async function recordTrackingInterruptionForUser(userId: string, reason: string): Promise<void> {
  const profile = await driverProfileForUser(userId);
  if (!profile) return;
  const open = await DriverTrackingSession.findOne({ driverId: profile._id, open: true });
  if (!open) return;
  const now = new Date();
  await DriverTrackingSession.updateOne(
    { _id: open._id },
    { $push: { interruptions: { reason, startedAt: now, endedAt: null } } }
  );
  await DriverLiveState.updateOne({ driverId: profile._id }, { $set: { serverHealth: reason === 'auth_expired' ? 'auth_expired' : 'interrupted' } });
}

function parseRecordedAt(value: string | undefined, receivedAt: Date): Date {
  if (!value) return receivedAt;
  const recordedAt = new Date(value);
  if (Number.isNaN(recordedAt.getTime())) throw new AppError('VALIDATION', 'recordedAt is invalid');
  if (recordedAt.getTime() - receivedAt.getTime() > MAX_FUTURE_MS) throw new AppError('VALIDATION', 'recordedAt is too far in the future');
  return recordedAt;
}

function metersBetween(a: number[], b: number[]): number {
  return haversineKm({ lat: a[1]!, lng: a[0]! }, { lat: b[1]!, lng: b[0]! }) * 1000;
}

async function ingestOne(
  profileId: Types.ObjectId,
  input: HeartbeatPointInput,
  receivedAt: Date
): Promise<{ clientPointId: string; accepted: boolean; duplicate?: boolean; reason?: string; usableForLive?: boolean; qualityFlag?: string }> {
  if (input.lat != null && (input.lat < -90 || input.lat > 90)) throw new AppError('VALIDATION', 'Latitude is out of range');
  if (input.lng != null && (input.lng < -180 || input.lng > 180)) throw new AppError('VALIDATION', 'Longitude is out of range');

  const clientPointId = input.clientPointId?.trim() || randomUUID();
  const existing = await LocationHistory.findOne({ driverId: profileId, clientPointId });
  if (existing) {
    return { clientPointId, accepted: true, duplicate: true, usableForLive: existing.usableForLive, qualityFlag: existing.qualityFlag };
  }

  const recordedAt = parseRecordedAt(input.recordedAt, receivedAt);
  const trackingSession = await findSessionForRecordedAt(profileId, recordedAt);
  const openSession = await DriverTrackingSession.findOne({ driverId: profileId, open: true });

  if (input.lat == null || input.lng == null) {
    if (!openSession) return { clientPointId, accepted: false, reason: 'no_active_service' };
    await closeOpenInterruptions(profileId);
    await DriverLiveState.updateOne(
      { driverId: profileId },
      {
        $set: {
          lastHeartbeatAt: receivedAt,
          deviceId: input.deviceId ?? null,
          ...(input.deviceHealth ? { deviceHealth: input.deviceHealth } : {})
        }
      },
      { upsert: true }
    );
    return { clientPointId, accepted: true, usableForLive: false, qualityFlag: 'ok' };
  }

  if (!trackingSession) {
    return { clientPointId, accepted: false, reason: 'no_tracking_session' };
  }

  const serviceIds = serviceIdsAt(trackingSession, recordedAt);
  if (serviceIds.length === 0) {
    return { clientPointId, accepted: false, reason: 'no_service_membership' };
  }

  const delayed = receivedAt.getTime() - recordedAt.getTime() > DELAYED_AFTER_MS || !trackingSession.open;
  const accuracy = input.accuracy ?? null;
  let qualityFlag = delayed ? 'delayed' : 'ok';
  if (accuracy != null && accuracy > HISTORY_ACCURACY) qualityFlag = 'poor_accuracy';

  const live = await DriverLiveState.findOne({ driverId: profileId });
  const previous = live?.location?.coordinates;
  const previousAt = live?.location?.recordedAt ? new Date(live.location.recordedAt) : null;
  if (previous && previousAt && recordedAt.getTime() > previousAt.getTime()) {
    const distanceM = metersBetween(previous, [input.lng, input.lat]);
    const elapsedS = Math.max(0.001, (recordedAt.getTime() - previousAt.getTime()) / 1000);
    const implied = distanceM / elapsedS;
    const reported = input.speed ?? null;
    const accuracySlack = Math.max(accuracy ?? 0, live?.location?.accuracy ?? 0);
    if ((implied > TELEPORT_SPEED_MPS && distanceM > TELEPORT_DISTANCE_M) || (reported != null && reported > TELEPORT_SPEED_MPS && distanceM > accuracySlack + TELEPORT_DISTANCE_M)) {
      qualityFlag = 'teleport_suspect';
    }
  }

  const liveAccuracyGate = LIVE_ACCURACY_EN_ROUTE;
  const newerThanPin = !previousAt || recordedAt.getTime() > previousAt.getTime();
  const usableForLive =
    Boolean(trackingSession.open) &&
    !delayed &&
    qualityFlag === 'ok' &&
    newerThanPin &&
    (accuracy == null || accuracy <= Math.max(liveAccuracyGate, 100));

  try {
    await LocationHistory.create({
      driverId: profileId,
      trackingSessionId: trackingSession._id,
      serviceIds: serviceIds.map(id => new Types.ObjectId(id)),
      coordinates: [input.lng, input.lat],
      accuracy,
      heading: input.heading ?? null,
      speed: input.speed ?? null,
      recordedAt,
      receivedAt,
      sequence: input.sequence ?? null,
      clientPointId,
      source: input.source ?? 'heartbeat',
      usableForLive,
      qualityFlag
    });
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      return { clientPointId, accepted: true, duplicate: true };
    }
    throw err;
  }

  const liveUpdate: Record<string, unknown> = {
    lastHeartbeatAt: receivedAt,
    deviceId: input.deviceId ?? live?.deviceId ?? null
  };
  if (input.deviceHealth) liveUpdate.deviceHealth = input.deviceHealth;
  if (delayed) liveUpdate.serverHealth = 'ok';
  if (usableForLive) {
    liveUpdate.location = {
      type: 'Point',
      coordinates: [input.lng, input.lat],
      accuracy,
      recordedAt,
      receivedAt,
      heading: input.heading ?? null,
      speed: input.speed ?? null
    };
    liveUpdate.serverHealth = 'ok';
  }
  if (trackingSession.open) {
    await closeOpenInterruptions(profileId);
    await DriverLiveState.updateOne({ driverId: profileId }, { $set: liveUpdate }, { upsert: true });
    await writeOutboxlessLocation(profileId, usableForLive);
  }

  return { clientPointId, accepted: true, usableForLive, qualityFlag };
}

async function writeOutboxlessLocation(driverId: Types.ObjectId, usableForLive: boolean): Promise<void> {
  const { hub } = await import('../../core/realtime/hub');
  hub.publish({
    id: randomUUID(),
    companyId: String(companyId()),
    type: usableForLive ? 'driver.location.updated' : 'driver.tracking.updated',
    payload: { driverId: String(driverId) },
    audience: { permission: 'tracking.view' }
  });
}

export async function heartbeat(userId: string, input: HeartbeatPointInput): Promise<unknown> {
  const result = await ingestHeartbeats(userId, [input]);
  const first = (result as { results: { accepted: boolean; reason?: string }[] }).results[0];
  return { at: new Date(), located: Boolean(input.lat != null && input.lng != null && first?.accepted), ...first };
}

export async function ingestHeartbeats(userId: string, points: HeartbeatPointInput[]): Promise<unknown> {
  const profile = await driverProfileForUser(userId);
  if (!profile) throw AppError.notFound('No driver profile is linked to this login');
  if (!Array.isArray(points) || points.length === 0) throw new AppError('VALIDATION', 'At least one location point is required');
  if (points.length > 50) throw new AppError('VALIDATION', 'A batch can contain at most 50 points');

  const ordered = [...points].sort((a, b) => {
    const left = a.recordedAt ? new Date(a.recordedAt).getTime() : 0;
    const right = b.recordedAt ? new Date(b.recordedAt).getTime() : 0;
    return left - right;
  });

  const receivedAt = new Date();
  const results = [];
  for (const point of ordered) {
    results.push(await ingestOne(profile._id as Types.ObjectId, point, receivedAt));
  }
  return { receivedAt, results };
}

function freshnessOf(heartbeatAge: number | null, rules: { freshnessSeconds: number; offlineAfterSeconds: number }): string {
  if (heartbeatAge == null) return 'no_location';
  if (heartbeatAge > rules.offlineAfterSeconds) return 'offline';
  if (heartbeatAge > rules.freshnessSeconds) return 'stale';
  return 'live';
}

async function reconcileOpenSessionsFromServices(): Promise<void> {
  const active = await ServiceJob.find({ status: { $in: [...ACTIVE_TRACKING_STATUSES] }, currentDriverId: { $ne: null } }).select('currentDriverId');
  const driverIds = [...new Set(active.map(service => String(service.currentDriverId)))];
  for (const driverId of driverIds) {
    const open = await DriverTrackingSession.findOne({ driverId, open: true });
    if (!open) await withTransaction(session => recomputeDriverTracking(session, driverId));
  }
}

export async function presence(): Promise<unknown[]> {
  await reconcileOpenSessionsFromServices();
  const rules = await companyPolicies();
  const openSessions = await DriverTrackingSession.find({ open: true }).limit(200);
  if (openSessions.length === 0) return [];
  const driverIds = openSessions.map(session => session.driverId);
  const profiles = await DriverProfile.find({ _id: { $in: driverIds } });
  const employees = await Employee.find({ _id: { $in: profiles.map(profile => profile.employeeId) } });
  const vehicles = await FleetVehicle.find({ _id: { $in: profiles.map(profile => profile.assignedVehicleId).filter(Boolean) } });
  const states = await DriverLiveState.find({ driverId: { $in: driverIds } });
  const services = await ServiceJob.find({ _id: { $in: openSessions.flatMap(session => session.activeServiceIds) } });
  const byDriver = new Map(states.map(state => [String(state.driverId), state]));
  const employeeById = new Map(employees.map(employee => [String(employee._id), employee]));
  const vehicleById = new Map(vehicles.map(vehicle => [String(vehicle._id), vehicle]));
  const serviceById = new Map(services.map(service => [String(service._id), service]));

  return profiles.map(profile => {
    const state = byDriver.get(String(profile._id));
    const employee = employeeById.get(String(profile.employeeId));
    const vehicle = profile.assignedVehicleId ? vehicleById.get(String(profile.assignedVehicleId)) : null;
    const session = openSessions.find(item => String(item.driverId) === String(profile._id));
    const heartbeatAge = state?.lastHeartbeatAt ? (Date.now() - state.lastHeartbeatAt.getTime()) / 1000 : null;
    const recorded = state?.location?.recordedAt ? new Date(state.location.recordedAt).getTime() : null;
    const freshness = freshnessOf(heartbeatAge, rules);
    const interrupted = (session?.interruptions ?? []).some(item => !item.endedAt);
    const status = derivePresence({
      heartbeatAgeSeconds: heartbeatAge,
      locationAgeSeconds: heartbeatAge,
      sessionActive: heartbeatAge != null && heartbeatAge <= rules.offlineAfterSeconds,
      checkedIn: true,
      onBreak: state?.onBreak ?? false,
      workState: (state?.workState as 'none' | 'assigned' | 'en_route' | 'arrived' | 'busy') ?? 'none',
      offlineAfterSeconds: rules.offlineAfterSeconds,
      staleAfterSeconds: rules.freshnessSeconds
    });
    const activeServices = (session?.activeServiceIds ?? []).map(id => {
      const service = serviceById.get(String(id));
      return service
        ? {
            id: String(service._id),
            reference: service.reference,
            status: service.status,
            location: service.location ?? null,
            destination: service.destination ?? null
          }
        : { id: String(id) };
    });
    return {
      driverId: String(profile._id),
      name: employee?.name ?? null,
      phone: employee?.phone ?? null,
      photoAttachmentId: employee?.photoAttachmentId ? String(employee.photoAttachmentId) : null,
      vehicle: vehicle ? { id: String(vehicle._id), name: vehicle.name, registration: vehicle.registration } : null,
      status,
      live: freshness === 'live' && !interrupted,
      trackingMode: 'service',
      trackingSessionId: session ? String(session._id) : null,
      workState: state?.workState ?? 'none',
      freshness,
      deviceHealth: state?.deviceHealth ?? null,
      serverHealth: interrupted ? state?.serverHealth ?? 'interrupted' : state?.serverHealth ?? 'ok',
      interrupted,
      activeServices,
      location: state?.location?.coordinates
        ? {
            lng: state.location.coordinates[0],
            lat: state.location.coordinates[1],
            accuracy: state.location.accuracy ?? null,
            heading: state.location.heading ?? null,
            speed: state.location.speed ?? null,
            recordedAt: state.location.recordedAt ?? null,
            receivedAt: state.location.receivedAt ?? null
          }
        : null,
      lastHeartbeatAt: state?.lastHeartbeatAt ?? null,
      locationAgeSeconds: recorded ? (Date.now() - recorded) / 1000 : null,
      heartbeatAgeSeconds: heartbeatAge
    };
  });
}

export async function locationHistory(
  driverId: string,
  query: { serviceId?: string; from?: string; to?: string; includeFlagged?: boolean } = {}
): Promise<unknown[]> {
  const filter: Record<string, unknown> = { driverId };
  if (query.serviceId) filter.serviceIds = query.serviceId;
  if (query.from || query.to) {
    filter.recordedAt = {
      ...(query.from ? { $gte: new Date(query.from) } : {}),
      ...(query.to ? { $lte: new Date(query.to) } : {})
    };
  }
  if (!query.includeFlagged) filter.qualityFlag = { $nin: ['teleport_suspect'] };
  const rows = await LocationHistory.find(filter).sort({ recordedAt: 1 }).limit(2000);
  return rows.map(row => ({
    coordinates: row.coordinates,
    accuracy: row.accuracy,
    heading: row.heading ?? null,
    speed: row.speed ?? null,
    recordedAt: row.recordedAt,
    receivedAt: row.receivedAt ?? null,
    trackingSessionId: row.trackingSessionId ? String(row.trackingSessionId) : null,
    serviceIds: (row.serviceIds ?? []).map(String),
    qualityFlag: row.qualityFlag ?? 'ok',
    usableForLive: row.usableForLive ?? false,
    clientPointId: row.clientPointId ?? null
  }));
}

export async function ensureTrackingIndexes(): Promise<void> {
  await DriverTrackingSession.syncIndexes();
  await LocationHistory.syncIndexes();
  await DriverLiveState.syncIndexes();
}
