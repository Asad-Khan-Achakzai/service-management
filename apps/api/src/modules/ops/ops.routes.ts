import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import { ACCOUNT, type PermissionKey } from '@vsp/shared';
import { resolveMapsLink } from './maps-resolve';
import { AppError } from '../../core/errors';
import { asyncHandler } from '../../core/http/async-handler';
import { sendData } from '../../core/http/respond';
import { validate, zObjectId } from '../../core/validation/validate';
import { hashRequest, runIdempotent } from '../../core/idempotency/idempotency';
import { authenticate } from '../../core/auth/authenticate';
import { enforceSupportReadOnly, rateLimit, requirePermission } from '../../core/auth/http';
import { runWithTenant } from '../../core/db/tenant-context';
import { actorFrom } from '../access/directory';
import { registerJobHandler } from '../../core/queue/worker';
import { currentDevice } from '../notifications/devices';
import { currentOffers, markOfferSeen, offerProgress } from '../offers/offers';
import { dispatchReadiness } from '../offers/readiness';
import { expireOffer } from './services';
import { generateDueRecurringExpenses, purgeOldLocations } from './rest';
import { Company } from '../access/models';
import { enqueueJob } from '../../core/queue/work-queue';
import { Job } from '../../core/queue/work-queue.model';
import { registerScheduledTask } from '../../core/queue/scheduler';
import * as master from './master';
import * as services from './services';
import * as rest from './rest';
import * as shifts from './shifts';
import * as closeout from './attendance-closeout';
import { attendanceReport, attendanceReportCsv } from './attendance-reports';
import { assertCivilDate, assertDateRangeValues } from './attendance-day';
import * as files from './files';
import { setEmployeePhoto, setOwnEmployeePhoto } from './employee-photo';
import { addRecordedDocument, deleteRecordedDocument, driverAssignedVehicle, listRecordedDocuments, setAssetPhoto, setCompanyLogo, setVehiclePhoto } from './record-media';
import { User } from '../access/models';
import { intakeUploadParser, saveIntakeMultipart, discardUnownedUpload } from '../../core/files/multipart-upload';
import { authorizeFileRead, streamAuthorizedFile } from '../../core/files/file-read';
import { companyStorageUsage, runFileCleanup } from '../../core/files/file-cleanup';
import type { NextFunction, Response } from 'express';
import multer from 'multer';
import { readCursorPage } from '../../core/http/list-query';
import { accountStatement, postBalancedJournal, postJournal, reverseJournal, runIntegrity, setPeriodStatus, trialBalance } from './ledger';

registerJobHandler('dispatch.offer_timeout', async payload => {
  const id = payload && typeof payload === 'object' ? (payload as { assignmentId?: string }).assignmentId : undefined;
  if (id) await expireOffer(id);
});
registerJobHandler('tracking.purge', async () => {
  await purgeOldLocations();
});
registerJobHandler('ledger.integrity', async (_payload, job) => {
  const result = await runIntegrity();
  await Job.updateOne({ _id: job._id }, { $set: { result } });
});
registerJobHandler('expenses.recur', async () => {
  await generateDueRecurringExpenses();
});
registerJobHandler('files.cleanup', async () => {
  await runFileCleanup();
});
registerJobHandler('attendance.closeout', async () => {
  await closeout.runAttendanceCloseout();
});
registerJobHandler('documents.expiry', async () => {
  const { publishDocumentExpiry } = await import('../notifications/document-expiry');
  await publishDocumentExpiry();
});

export async function enqueueDailyCompanyJobs(): Promise<void> {
  const companies = await Company.find({ status: 'active' }).select('_id');
  const day = new Date().toISOString().slice(0, 10);
  for (const company of companies) {
    await enqueueJob({ type: 'tracking.purge', companyId: company._id, dedupKey: `purge:${day}:${String(company._id)}`, payload: {} });
    await enqueueJob({ type: 'ledger.integrity', companyId: company._id, dedupKey: `integrity:${day}:${String(company._id)}`, payload: {} });
    await enqueueJob({ type: 'expenses.recur', companyId: company._id, dedupKey: `recur:${day}:${String(company._id)}`, payload: {} });
    await enqueueJob({ type: 'files.cleanup', companyId: company._id, dedupKey: `files:${day}:${String(company._id)}`, payload: {} });
    await enqueueJob({ type: 'documents.expiry', companyId: company._id, dedupKey: `documents:${day}:${String(company._id)}`, payload: {} });
  }
}

export async function enqueueAttendanceCloseout(): Promise<void> {
  const companies = await Company.find({ status: 'active' }).select('_id');
  const slot = new Date().toISOString().slice(0, 16);
  for (const company of companies) {
    await enqueueJob({ type: 'attendance.closeout', companyId: company._id, dedupKey: `attendance:${slot}:${String(company._id)}`, payload: {} });
  }
}

registerScheduledTask({
  name: 'daily-company-maintenance',
  everyMs: 60 * 60 * 1000,
  run: enqueueDailyCompanyJobs
});
registerScheduledTask({
  name: 'attendance-closeout',
  everyMs: 5 * 60 * 1000,
  run: enqueueAttendanceCloseout
});

export const opsRouteRegistry: { method: string; path: string; permission: string }[] = [];
type Guard = 'authenticated' | PermissionKey | PermissionKey[];

function mount(method: 'get' | 'post' | 'patch' | 'delete', path: string, permission: Guard, handlers: RequestHandler[]): void {
  opsRouteRegistry.push({
    method: method.toUpperCase(),
    path: `/api/v1${path}`,
    permission: Array.isArray(permission) ? permission.join('|') : permission
  });
  const guards: RequestHandler[] = [authenticate, enforceSupportReadOnly];
  if (permission !== 'authenticated') guards.push(requirePermission(permission));
  opsRouter[method](path, ...guards, ...handlers);
}

function param(req: Request, key = 'id'): string {
  const value = req.params[key];
  if (typeof value !== 'string' || !value) throw new AppError('VALIDATION', 'Missing route parameter');
  return value;
}
function who(req: Request): string {
  if (!req.auth) throw AppError.unauthenticated();
  return req.auth.userId;
}
function idempotencyKey(req: Request): string {
  const key = req.header('idempotency-key');
  if (!key || key.length > 200) throw new AppError('VALIDATION', 'Idempotency-Key is required');
  return key;
}
function assignmentIdempotencyKey(req: Request): string {
  const key = req.header('assignment-idempotency-key');
  if (!key || key.length > 200) throw new AppError('VALIDATION', 'Assignment-Idempotency-Key is required');
  return key;
}
function continueWithTenant(req: Request, next: NextFunction, err?: unknown): void {
  const resume = () => {
    if (err) {
      next(err);
      return;
    }
    next();
  };
  if (!req.auth?.companyId) {
    resume();
    return;
  }
  runWithTenant(
    {
      companyId: req.auth.companyId,
      actor: { type: req.auth.realm === 'platform' ? 'platform' : 'user', id: req.auth.userId, label: req.auth.label },
      requestId: req.id,
      ip: req.ip
    },
    resume
  );
}

function parseMultipart(req: Request, res: Response, next: NextFunction): void {
  req.setTimeout(60_000);
  intakeUploadParser()(req, res, err => {
    if (!err) {
      continueWithTenant(req, next);
      return;
    }
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      continueWithTenant(req, next, new AppError('VALIDATION', 'The upload is larger than 20 MB'));
      return;
    }
    continueWithTenant(req, next, err);
  });
}
function sendList(res: Parameters<typeof sendData>[0], result: unknown): void {
  if (result && typeof result === 'object' && 'items' in result) {
    const page = result as { items: unknown; nextCursor: string | null; hasMore: boolean };
    sendData(res, page.items, { nextCursor: page.nextCursor, hasMore: page.hasMore });
    return;
  }
  sendData(res, result);
}

const point = z.object({
  address: z.string().optional(),
  lat: z.number().gte(-90).lte(90).optional(),
  lng: z.number().gte(-180).lte(180).optional()
});

export const opsRouter = Router();

mount('post', '/employees', 'employees.manage', [validate({ body: z.object({ name: z.string().min(1), phone: z.string().optional(), email: z.string().email().optional(), designation: z.string().optional() }) }), asyncHandler(async (req, res) => sendData(res, await master.createEmployee(req.body), undefined, 201))]);
mount('get', '/employees', 'employees.manage', [asyncHandler(async (req, res) => sendList(res, await master.listEmployees(typeof req.query.q === 'string' ? req.query.q : undefined, readCursorPage(req.query as Record<string, unknown>))))]);
mount('post', '/employees/:id/photo', 'authenticated', [validate({ body: z.object({ attachmentId: z.string().min(1) }) }), asyncHandler(async (req, res) => sendData(res, await setEmployeePhoto(who(req), param(req), req.body.attachmentId, req.auth?.permissions ?? new Set())))]);
mount('delete', '/employees/:id/photo', 'authenticated', [asyncHandler(async (req, res) => sendData(res, await setEmployeePhoto(who(req), param(req), null, req.auth?.permissions ?? new Set())))]);
mount('post', '/me/photo', 'authenticated', [validate({ body: z.object({ attachmentId: z.string().min(1) }) }), asyncHandler(async (req, res) => sendData(res, await setOwnEmployeePhoto(who(req), req.body.attachmentId, req.auth?.permissions ?? new Set())))]);
mount('delete', '/me/photo', 'authenticated', [asyncHandler(async (req, res) => sendData(res, await setOwnEmployeePhoto(who(req), null, req.auth?.permissions ?? new Set())))]);
mount('post', '/drivers', 'drivers.create', [validate({ body: z.object({ name: z.string().min(1), phone: z.string().optional(), email: z.string().email().optional(), password: z.string().min(10).optional(), licenceNumber: z.string().optional(), capabilityTags: z.array(z.string()).optional(), joiningDate: z.string().optional(), leavingDate: z.string().optional() }) }), asyncHandler(async (req, res) => {
  const result = await runIdempotent(
    { userId: who(req), key: idempotencyKey(req) },
    hashRequest(req.body),
    async session => ({ statusCode: 201, body: await master.createDriver(actorFrom(req.auth!), req.body, session) }),
    { persistClientErrors: true }
  );
  if (result.statusCode >= 400) {
    const stored = result.body as { error?: { code?: string; message?: string; details?: unknown } };
    res.status(result.statusCode).json({
      error: {
        code: stored.error?.code ?? 'DUPLICATE',
        message: stored.error?.message ?? 'Request failed',
        details: stored.error?.details,
        requestId: req.id
      }
    });
    return;
  }
  sendData(res, result.body, undefined, result.statusCode);
})]);
mount('get', '/drivers', 'employees.manage', [asyncHandler(async (req, res) => sendList(res, await master.listDrivers(Boolean(req.auth?.permissions.has('compensation.manage')), readCursorPage(req.query as Record<string, unknown>))))]);
mount('get', '/drivers/:id', 'employees.manage', [asyncHandler(async (req, res) => sendData(res, await master.getDriver(param(req), Boolean(req.auth?.permissions.has('compensation.manage')))))]);
mount('patch', '/drivers/:id', 'employees.manage', [validate({ body: z.object({ name: z.string().min(1).optional(), phone: z.string().nullable().optional(), email: z.union([z.string().email(), z.literal('')]).nullable().optional(), licenceNumber: z.string().nullable().optional(), areaLabel: z.string().nullable().optional(), joiningDate: z.string().nullable().optional(), leavingDate: z.string().nullable().optional() }) }), asyncHandler(async (req, res) => sendData(res, await master.updateDriver(param(req), req.body)))]);
mount('patch', '/drivers/:id/dispatchable', 'employees.manage', [validate({ body: z.object({ dispatchable: z.boolean() }) }), asyncHandler(async (req, res) => sendData(res, await master.setDispatchable(param(req), req.body.dispatchable)))]);
mount('patch', '/drivers/:id/capacity', 'employees.manage', [validate({ body: z.object({ maxLiveServices: z.number().int().min(1) }) }), asyncHandler(async (req, res) => sendData(res, await master.setDriverCapacity(param(req), req.body.maxLiveServices)))]);
mount('post', '/drivers/:id/link-user', 'employees.manage', [validate({ body: z.object({ userId: z.string() }) }), asyncHandler(async (req, res) => sendData(res, await master.linkDriverUser(param(req), req.body.userId)))]);
mount('post', '/drivers/:id/unlink-user', 'employees.manage', [asyncHandler(async (req, res) => sendData(res, await master.unlinkDriverUser(param(req))))]);
mount('post', '/compensation', 'compensation.manage', [validate({ body: z.object({ employeeId: z.string(), type: z.string(), basisPoints: z.number().int().optional(), fixedMinor: z.number().int().optional(), salaryMinor: z.number().int().optional(), effectiveFrom: z.string() }) }), asyncHandler(async (req, res) => sendData(res, await master.addCompensation(req.body), undefined, 201))]);
mount('post', '/documents', 'documents.manage', [validate({ body: z.object({ ownerType: z.string(), ownerId: z.string(), documentType: z.string(), number: z.string().optional(), expiryDate: z.string().optional(), attachmentId: z.string().optional() }) }), asyncHandler(async (req, res) => sendData(res, await addRecordedDocument(who(req), req.auth?.permissions ?? new Set(), req.body), undefined, 201))]);
mount('get', '/documents', 'documents.view', [asyncHandler(async (req, res) => sendData(res, await listRecordedDocuments(req.auth?.permissions ?? new Set(), typeof req.query.ownerType === 'string' ? req.query.ownerType : undefined, typeof req.query.ownerId === 'string' ? req.query.ownerId : undefined)))]);
mount('delete', '/documents/:id', 'documents.manage', [asyncHandler(async (req, res) => sendData(res, await deleteRecordedDocument(req.auth?.permissions ?? new Set(), param(req))))]);
mount('post', '/customers', 'customers.manage', [validate({ body: z.object({ name: z.string().min(1), phone: z.string().optional(), email: z.string().email().optional(), address: z.string().optional(), notes: z.string().optional(), isCreditCustomer: z.boolean().optional(), creditLimitMinor: z.number().int().optional() }) }), asyncHandler(async (req, res) => sendData(res, await master.createCustomer(req.body), undefined, 201))]);
mount('get', '/customers', 'customers.manage', [asyncHandler(async (req, res) => sendList(res, await master.listCustomers(typeof req.query.q === 'string' ? req.query.q : undefined, readCursorPage(req.query as Record<string, unknown>))))]);
mount('get', '/customers/:id', 'customers.manage', [asyncHandler(async (req, res) => sendData(res, await master.getCustomer(param(req))))]);
mount('patch', '/customers/:id', 'customers.manage', [validate({ body: z.object({ name: z.string().min(1).optional(), phone: z.string().optional(), email: z.union([z.string().email(), z.literal('')]).optional(), address: z.string().optional(), notes: z.string().optional(), isCreditCustomer: z.boolean().optional(), creditLimitMinor: z.number().int().nullable().optional() }) }), asyncHandler(async (req, res) => sendData(res, await master.updateCustomer(param(req), req.body)))]);
mount('post', '/customers/:id/vehicles', 'customers.manage', [validate({ body: z.object({ plate: z.string().min(1), make: z.string().optional(), model: z.string().optional() }) }), asyncHandler(async (req, res) => sendData(res, await master.addCustomerVehicle(param(req), req.body), undefined, 201))]);
mount('post', '/catalogue/categories', 'catalogue.manage', [validate({ body: z.object({ name: z.string().min(1) }) }), asyncHandler(async (req, res) => sendData(res, await master.createCategory(req.body.name), undefined, 201))]);
mount('post', '/catalogue/types', 'catalogue.manage', [validate({ body: z.object({ categoryId: z.string(), name: z.string(), code: z.string(), pricing: z.object({ method: z.enum(['flat', 'per_km', 'callout_plus_distance']), defaultChargeMinor: z.number().int().nonnegative(), perKmMinor: z.number().int().nonnegative().optional() }), fields: z.array(z.object({ key: z.string(), label: z.string(), type: z.string(), required: z.boolean().optional() })).max(25).optional(), requirements: z.object({ pickup: z.boolean().optional(), destination: z.boolean().optional(), vehicle: z.boolean().optional(), photos: z.boolean().optional(), equipmentTags: z.array(z.string()).optional() }).optional(), reviewRequired: z.boolean().optional() }) }), asyncHandler(async (req, res) => sendData(res, await master.publishType(req.body), undefined, 201))]);
mount('get', '/catalogue', 'services.create', [asyncHandler(async (_req, res) => sendData(res, await master.listCatalogue()))]);
mount('post', '/catalogue/seed', 'catalogue.manage', [asyncHandler(async (_req, res) => sendData(res, await master.seedDefaultCatalogue()))]);
mount('post', '/fleet/vehicles', 'fleet.manage', [validate({ body: z.object({ name: z.string(), registration: z.string(), make: z.string().optional(), model: z.string().optional(), capabilityTags: z.array(z.string()).optional() }) }), asyncHandler(async (req, res) => sendData(res, await master.createFleetVehicle(req.body), undefined, 201))]);
mount('get', '/fleet/vehicles', 'fleet.manage', [asyncHandler(async (_req, res) => sendData(res, await master.listFleetVehicles()))]);
mount('get', '/fleet/vehicles/:id', 'fleet.manage', [asyncHandler(async (req, res) => sendData(res, await master.getFleetVehicle(param(req))))]);
mount('patch', '/fleet/vehicles/:id', 'fleet.manage', [validate({ body: z.object({ name: z.string().min(1).optional(), registration: z.string().min(1).optional(), make: z.string().nullable().optional(), model: z.string().nullable().optional(), assignedDriverId: z.string().nullable().optional() }) }), asyncHandler(async (req, res) => sendData(res, await master.updateFleetVehicle(param(req), req.body)))]);
mount('post', '/fleet/vehicles/:id/photo', 'fleet.manage', [validate({ body: z.object({ attachmentId: z.string().min(1) }) }), asyncHandler(async (req, res) => sendData(res, await setVehiclePhoto(who(req), param(req), req.body.attachmentId)))]);
mount('delete', '/fleet/vehicles/:id/photo', 'fleet.manage', [asyncHandler(async (req, res) => sendData(res, await setVehiclePhoto(who(req), param(req), null)))]);
mount('get', '/driver/vehicle', 'authenticated', [asyncHandler(async (req, res) => {
  const user = await User.findById(who(req));
  sendData(res, await driverAssignedVehicle(user?.employeeId ? String(user.employeeId) : null));
})]);
mount('post', '/fleet/vehicles/:id/maintenance', 'fleet.manage', [validate({ body: z.object({ type: z.string(), date: z.string(), description: z.string(), costMinor: z.number().int().optional() }) }), asyncHandler(async (req, res) => sendData(res, await rest.addMaintenance({ ...req.body, vehicleId: param(req) }), undefined, 201))]);
mount('post', '/fleet/vehicles/:id/incidents', 'fleet.manage', [validate({ body: z.object({ description: z.string().min(1), severity: z.enum(['low', 'medium', 'high']).optional(), occurredAt: z.string().optional() }) }), asyncHandler(async (req, res) => sendData(res, await rest.addIncident({ ...req.body, vehicleId: param(req) }), undefined, 201))]);
mount('get', '/fleet/vehicles/:id/incidents', 'fleet.manage', [asyncHandler(async (req, res) => sendData(res, await rest.listIncidents(param(req))))]);
mount('post', '/shifts', 'schedules.manage', [validate({ body: z.object({ name: z.string(), startMinutes: z.number().int(), endMinutes: z.number().int(), graceMinutes: z.number().int().optional() }) }), asyncHandler(async (req, res) => sendData(res, await shifts.createShift(req.body), undefined, 201))]);
mount('get', '/shifts', ['schedules.manage', 'attendance.view', 'employees.manage'], [asyncHandler(async (_req, res) => sendData(res, await shifts.listShifts()))]);
mount('get', '/shifts/:id', ['schedules.manage', 'attendance.view', 'employees.manage'], [asyncHandler(async (req, res) => sendData(res, await shifts.getShift(param(req))))]);
mount('patch', '/shifts/:id', 'schedules.manage', [validate({ body: z.object({ name: z.string().optional(), startMinutes: z.number().int().optional(), endMinutes: z.number().int().optional(), graceMinutes: z.number().int().optional(), effectiveDate: z.string().optional() }) }), asyncHandler(async (req, res) => sendData(res, await shifts.updateShift(param(req), req.body, who(req))))]);
mount('post', '/shifts/:id/deactivate', 'schedules.manage', [validate({ body: z.object({ effectiveDate: z.string() }) }), asyncHandler(async (req, res) => sendData(res, await shifts.deactivateShift(param(req), req.body.effectiveDate, who(req))))]);
mount('get', '/shift-assignments', ['schedules.manage', 'attendance.view', 'employees.manage'], [asyncHandler(async (req, res) => sendData(res, await shifts.listAssignments({ shiftId: typeof req.query.shiftId === 'string' ? req.query.shiftId : undefined, employeeId: typeof req.query.employeeId === 'string' ? req.query.employeeId : undefined })))]);
mount('post', '/shift-assignments', 'schedules.manage', [validate({ body: z.object({ shiftId: z.string(), employeeIds: z.array(z.string()).min(1), workingDays: z.array(z.number().int()).optional(), effectiveFrom: z.string(), effectiveTo: z.string().nullable().optional(), endPrevious: z.boolean().optional() }) }), asyncHandler(async (req, res) => sendData(res, await shifts.assignEmployees(who(req), req.body), undefined, 201))]);
mount('post', '/shift-assignments/:id/end', 'schedules.manage', [validate({ body: z.object({ effectiveTo: z.string(), reason: z.string().optional() }) }), asyncHandler(async (req, res) => sendData(res, await shifts.endAssignment(param(req), req.body.effectiveTo, who(req), req.body.reason)))]);
mount('post', '/schedules', 'schedules.manage', [validate({ body: z.object({ employeeId: z.string(), date: z.string(), shiftId: z.string() }) }), asyncHandler(async (req, res) => sendData(res, await master.scheduleShift(req.body), undefined, 201))]);

mount('post', '/maps/resolve-link', 'services.create', [validate({ body: z.object({ url: z.string().min(1).max(2048) }) }), asyncHandler(async (req, res) => {
  rateLimit(`maps-resolve:${who(req)}`, 20);
  sendData(res, await resolveMapsLink(req.body.url));
})]);
mount('post', '/services', 'services.create', [validate({ body: z.object({ serviceTypeId: z.string(), customerId: z.string().optional(), customerVehicleId: z.string().optional(), distanceKm: z.number().nonnegative().optional(), discountMinor: z.number().int().nonnegative().optional(), attributes: z.record(z.string(), z.unknown()).optional(), location: point.optional(), destination: point.optional(), notes: z.string().optional() }) }), asyncHandler(async (req, res) => sendData(res, await services.createService(req.body, { canDiscount: Boolean(req.auth?.permissions.has('services.discount')) }), undefined, 201))]);
mount('post', '/services/quote', 'services.create', [validate({ body: z.object({ serviceTypeId: z.string(), distanceKm: z.number().nonnegative().optional(), discountMinor: z.number().int().nonnegative().optional() }) }), asyncHandler(async (req, res) => sendData(res, await services.quoteService(req.body, Boolean(req.auth?.permissions.has('services.discount')))))]);
mount('post', '/services/intake', 'services.create', [validate({ body: z.object({ intent: z.enum(['draft', 'queue', 'assign']), serviceTypeId: z.string().optional(), title: z.string().optional(), customerId: z.string().optional(), customerVehicleId: z.string().optional(), customerName: z.string().max(200).optional(), distanceKm: z.number().nonnegative().optional(), discountMinor: z.number().int().nonnegative().optional(), attributes: z.record(z.string(), z.unknown()).optional(), location: point.optional(), destination: point.optional(), notes: z.string().optional(), notesFormat: z.enum(['plain', 'html']).optional(), contactPhone: z.string().optional(), agreedPriceMinor: z.number().int().nonnegative().optional(), driverId: z.string().optional(), intakeAttachmentIds: z.array(z.string()).max(12).optional() }) }), asyncHandler(async (req, res) => {
  if (req.body.intent === 'assign' && !req.auth?.permissions.has('dispatch.assign')) throw AppError.forbidden();
  if (req.body.intent === 'assign' && !req.body.driverId) throw new AppError('VALIDATION', 'driverId is required when assigning');
  const assignmentKey = req.body.intent === 'assign' ? assignmentIdempotencyKey(req) : null;
  const intakeKey = idempotencyKey(req);
  const result = await runIdempotent({ userId: who(req), key: intakeKey }, hashRequest(req.body), async session => ({
    statusCode: 201,
    body: await services.intakeService(who(req), req.body, Boolean(req.auth?.permissions.has('services.discount')), session, intakeKey)
  }));
  let body = result.body as Record<string, unknown>;
  if (req.body.intent === 'assign') {
    if (result.replayed) {
      body = await services.overlayLiveAssignment(body);
    } else {
      const serviceId = String(body.serviceId);
      const version = Number(body.version);
      try {
        const assigned = await runIdempotent(
          { userId: who(req), key: assignmentKey! },
          hashRequest({ id: serviceId, driverId: req.body.driverId, version }),
          async session => ({ statusCode: 200, body: await services.assignDriver(who(req), serviceId, req.body.driverId, version, undefined, session) })
        );
        const assignedBody = assigned.body as { id: string; expiresAt: Date; status: string };
        const live = await services.overlayLiveAssignment({ ...body, assignmentId: assignedBody.id });
        body = { ...live, assignmentResult: 'offer_sent' };
      } catch (err) {
        const existing = await services.recoverExistingAssignment(serviceId);
        if (existing) {
          body = await services.overlayLiveAssignment(body);
        } else {
          const reason = err instanceof AppError ? err.message : 'The driver is no longer available';
          body = { ...body, assignmentId: null, assignmentResult: 'driver_unavailable', unavailableReason: reason, driverAccepted: false };
        }
      }
    }
  }
  sendData(res, body, undefined, result.statusCode);
})]);
mount('post', '/dispatch/recommendations/preview', 'dispatch.assign', [validate({ body: z.object({ serviceTypeId: z.string().optional(), location: point.optional() }) }), asyncHandler(async (req, res) => sendData(res, await services.previewRecommendations(req.body)))]);
// `services.create` also opens these reads so a role that predates `services.view` keeps its access.
mount('get', '/services', ['services.view', 'services.create'], [asyncHandler(async (req, res) => sendList(res, await services.listServices({ status: typeof req.query.status === 'string' ? req.query.status : undefined, q: typeof req.query.q === 'string' ? req.query.q : undefined }, readCursorPage(req.query as Record<string, unknown>))))]);
mount('get', '/services/:id', ['services.view', 'services.create'], [asyncHandler(async (req, res) => sendData(res, await services.getService(param(req))))]);
mount('post', '/services/:id/submit', 'services.edit', [validate({ body: z.object({ version: z.number().int() }) }), asyncHandler(async (req, res) => sendData(res, await services.submitService(param(req), req.body.version)))]);
mount('post', '/services/:id/cancel', 'services.cancel', [validate({ body: z.object({ version: z.number().int(), reason: z.string().min(1) }) }), asyncHandler(async (req, res) => sendData(res, await services.cancelService(param(req), req.body.version, req.body.reason)))]);
mount('get', '/services/:id/recommendations', 'dispatch.assign', [asyncHandler(async (req, res) => sendData(res, await services.recommendDrivers(param(req))))]);
mount('post', '/services/:id/assign', 'dispatch.assign', [validate({ body: z.object({ driverId: z.string(), version: z.number().int(), overrideReason: z.string().optional() }) }), asyncHandler(async (req, res) => {
  try {
    const result = await runIdempotent({ userId: who(req), key: idempotencyKey(req) }, hashRequest({ id: param(req), ...req.body }), async session => ({ statusCode: 200, body: await services.assignDriver(who(req), param(req), req.body.driverId, req.body.version, req.body.overrideReason, session, Boolean(req.auth?.permissions.has('dispatch.override'))) }));
    sendData(res, result.body, undefined, result.statusCode);
  } catch (err) {
    const recoverable = err instanceof AppError && ['STALE_VERSION', 'INVALID_TRANSITION', 'CONFLICT', 'DUPLICATE'].includes(err.code);
    if (recoverable) {
      const existing = await services.recoverExistingAssignment(param(req));
      if (existing) {
        sendData(res, existing, undefined, 200);
        return;
      }
    }
    throw err;
  }
})]);
mount('post', '/services/:id/reassign', 'dispatch.assign', [validate({ params: z.object({ id: zObjectId }), body: z.object({ driverId: zObjectId, version: z.number().int(), reason: z.string().trim().min(1).max(300), overrideReason: z.string().max(300).optional() }).strict() }), asyncHandler(async (req, res) => {
  const result = await runIdempotent({ userId: who(req), key: idempotencyKey(req) }, hashRequest({ id: param(req), ...req.body }), async session => ({ statusCode: 200, body: await services.reassignService(who(req), param(req), req.body.driverId, req.body.version, req.body.reason, session, req.body.overrideReason, Boolean(req.auth?.permissions.has('dispatch.override'))) }));
  sendData(res, result.body, undefined, result.statusCode);
})]);
mount('post', '/services/:id/verify', 'services.review', [validate({ body: z.object({ version: z.number().int() }) }), asyncHandler(async (req, res) => {
  const result = await runIdempotent({ userId: who(req), key: idempotencyKey(req) }, hashRequest({ id: param(req), ...req.body }), async () => ({ statusCode: 200, body: await services.verifyService(who(req), param(req), req.body.version) }));
  sendData(res, result.body, undefined, result.statusCode);
})]);
mount('post', '/services/:id/return', 'services.review', [validate({ body: z.object({ version: z.number().int(), reason: z.string().min(1) }) }), asyncHandler(async (req, res) => sendData(res, await services.returnService(who(req), param(req), req.body.version, req.body.reason)))]);
mount('post', '/services/:id/payments', 'finance.payments.record', [validate({ body: z.object({ amountMinor: z.number().int().positive(), method: z.string(), receiverType: z.enum(['driver', 'company']), receiverId: z.string().optional(), sourceKey: z.string().optional(), confirmDuplicate: z.boolean().optional() }) }), asyncHandler(async (req, res) => {
  const result = await runIdempotent({ userId: who(req), key: idempotencyKey(req) }, hashRequest(req.body), async session => ({ statusCode: 201, body: await services.recordPayment(session, { ...req.body, serviceId: param(req), receiverId: req.body.receiverId ?? ACCOUNT.cash, actorId: who(req) }) }));
  sendData(res, result.body, undefined, result.statusCode);
})]);
mount('post', '/services/:id/refunds', 'finance.refund', [validate({ body: z.object({ amountMinor: z.number().int().positive() }) }), asyncHandler(async (req, res) => sendData(res, await services.refundService(who(req), param(req), req.body.amountMinor), undefined, 201))]);

mount('get', '/driver/services', 'authenticated', [asyncHandler(async (req, res) => {
  const profile = await services.driverForUser(who(req));
  const listed = await services.listServices({ driverId: String(profile._id), active: req.query.active === '1' || req.query.active === 'true' }, readCursorPage(req.query as Record<string, unknown>));
  const hide = (rows: unknown[]) => rows.map(row => services.hideContact(row as { status: string }));
  sendList(res, Array.isArray(listed) ? hide(listed) : { ...listed, items: hide(listed.items) });
})]);
mount('get', '/driver/services/:id', 'authenticated', [asyncHandler(async (req, res) => {
  const profile = await services.driverForUser(who(req));
  const detail = await services.getService(param(req)) as { status: string; currentDriverId?: string | null };
  if (detail.currentDriverId !== String(profile._id)) throw AppError.notFound();
  sendData(res, services.hideContact(detail));
})]);
mount('get', '/driver/offers/current', 'authenticated', [asyncHandler(async (req, res) => sendData(res, await currentOffers(who(req))))]);
mount('post', '/driver/offers/:id/seen', 'authenticated', [validate({ params: z.object({ id: zObjectId }) }), asyncHandler(async (req, res) => sendData(res, await markOfferSeen(req.auth!, param(req))))]);
mount('get', '/services/:id/offer', ['dispatch.assign', 'services.view'], [validate({ params: z.object({ id: zObjectId }) }), asyncHandler(async (req, res) => sendData(res, await offerProgress(param(req))))]);
mount('get', '/dispatch/alert-readiness', 'dispatch.assign', [asyncHandler(async (_req, res) => sendData(res, await dispatchReadiness()))]);
mount('get', '/driver/offers/:id', 'authenticated', [validate({ params: z.object({ id: zObjectId }) }), asyncHandler(async (req, res) => sendData(res, await services.getDriverOffer(who(req), param(req))))]);
mount('post', '/driver/assignments/:id/respond', 'authenticated', [validate({ body: z.object({ decision: z.enum(['accepted', 'rejected']), reason: z.string().max(300).optional() }) }), asyncHandler(async (req, res) => sendData(res, await services.respondToAssignment(who(req), param(req), { ...req.body, deviceId: String((await currentDevice(req.auth!))?._id ?? '') || null })))]);
mount('post', '/driver/services/:id/advance', 'authenticated', [validate({ body: z.object({ to: z.string(), version: z.number().int() }) }), asyncHandler(async (req, res) => sendData(res, await services.driverAdvance(who(req), param(req), req.body.to, req.body.version)))]);
mount('post', '/driver/services/:id/complete', 'authenticated', [validate({ body: z.object({ version: z.number().int(), payments: z.array(z.object({ sourceKey: z.string(), amountMinor: z.number().int().positive(), method: z.string(), receiverType: z.enum(['driver', 'company']) })).optional(), tips: z.array(z.object({ sourceKey: z.string(), amountMinor: z.number().int().positive(), custody: z.string().optional() })).optional(), photoAttachmentIds: z.array(z.string()).max(6).optional() }) }), asyncHandler(async (req, res) => {
  const result = await runIdempotent({ userId: who(req), key: idempotencyKey(req) }, hashRequest({ id: param(req), ...req.body }), async () => ({ statusCode: 200, body: await services.completeService(who(req), { ...req.body, serviceId: param(req) }) }));
  sendData(res, result.body, undefined, result.statusCode);
})]);
mount('post', '/driver/check-in', 'authenticated', [validate({ body: z.object({ lat: z.number().optional(), lng: z.number().optional(), accuracy: z.number().optional(), selfieAttachmentId: z.string().optional() }) }), asyncHandler(async (req, res) => {
  const result = await runIdempotent({ userId: who(req), key: idempotencyKey(req) }, hashRequest(req.body), async session => ({ statusCode: 201, body: await rest.checkIn(who(req), req.body, session) }));
  sendData(res, result.body, undefined, result.statusCode);
})]);
mount('post', '/driver/check-out', 'authenticated', [asyncHandler(async (req, res) => {
  const result = await runIdempotent({ userId: who(req), key: idempotencyKey(req) }, hashRequest({ checkOut: true }), async session => ({ statusCode: 200, body: await rest.checkOut(who(req), session) }));
  sendData(res, result.body, undefined, result.statusCode);
})]);
mount('get', '/driver/tracking-state', 'authenticated', [asyncHandler(async (req, res) => sendData(res, await rest.trackingState(who(req))))]);
mount('post', '/driver/heartbeat', 'authenticated', [validate({ body: z.object({ lat: z.number().optional(), lng: z.number().optional(), accuracy: z.number().optional(), heading: z.number().optional(), speed: z.number().optional(), recordedAt: z.string().optional(), sequence: z.number().int().optional(), clientPointId: z.string().min(1).max(80).optional(), source: z.string().optional(), deviceId: z.string().optional(), deviceHealth: z.string().optional() }) }), asyncHandler(async (req, res) => sendData(res, await rest.heartbeat(who(req), req.body)))]);
mount('post', '/driver/heartbeats', 'authenticated', [validate({ body: z.object({ points: z.array(z.object({ lat: z.number().optional(), lng: z.number().optional(), accuracy: z.number().optional(), heading: z.number().optional(), speed: z.number().optional(), recordedAt: z.string().optional(), sequence: z.number().int().optional(), clientPointId: z.string().min(1).max(80).optional(), source: z.string().optional(), deviceId: z.string().optional(), deviceHealth: z.string().optional() })).min(1).max(50) }) }), asyncHandler(async (req, res) => sendData(res, await rest.ingestHeartbeats(who(req), req.body.points)))]);
mount('get', '/driver/account', 'authenticated', [asyncHandler(async (req, res) => {
  const profile = await services.driverForUser(who(req));
  sendData(res, await rest.driverAccount(String(profile._id)));
})]);
mount('post', '/leave', 'authenticated', [validate({ body: z.object({ type: z.string(), from: z.string(), to: z.string(), reason: z.string().optional(), attachmentIds: z.array(z.string()).max(2).optional() }) }), asyncHandler(async (req, res) => sendData(res, await rest.requestLeave(who(req), req.body), undefined, 201))]);
mount('get', '/leave/mine', 'authenticated', [asyncHandler(async (req, res) => sendData(res, await rest.listMyLeave(who(req))))]);

mount('get', '/attendance', 'attendance.view', [asyncHandler(async (req, res) => {
  const date = typeof req.query.date === 'string' ? req.query.date : undefined;
  if (date) assertCivilDate(date);
  sendList(res, await rest.listAttendance(date, readCursorPage(req.query as Record<string, unknown>), {
    from: typeof req.query.from === 'string' ? req.query.from : undefined,
    to: typeof req.query.to === 'string' ? req.query.to : undefined,
    employeeId: typeof req.query.employeeId === 'string' ? req.query.employeeId : undefined,
    hoursStatus: typeof req.query.hoursStatus === 'string' ? req.query.hoursStatus : undefined,
    shiftId: typeof req.query.shiftId === 'string' ? req.query.shiftId : undefined
  }));
})]);
mount('get', '/attendance/summary', 'attendance.view', [asyncHandler(async (req, res) => {
  const date = typeof req.query.date === 'string' ? req.query.date : undefined;
  if (date) assertCivilDate(date);
  sendData(res, await rest.attendanceSummary(date, {
    shiftId: typeof req.query.shiftId === 'string' ? req.query.shiftId : undefined,
    status: typeof req.query.status === 'string' ? req.query.status : undefined
  }));
})]);
mount('get', '/attendance/reports', 'attendance.view', [asyncHandler(async (req, res) => {
  const range = assertDateRangeValues(typeof req.query.from === 'string' ? req.query.from : undefined, typeof req.query.to === 'string' ? req.query.to : undefined);
  sendData(res, await attendanceReport({ from: range.from, to: range.to, employeeId: typeof req.query.employeeId === 'string' ? req.query.employeeId : undefined, shiftId: typeof req.query.shiftId === 'string' ? req.query.shiftId : undefined }));
})]);
mount('get', '/attendance/reports.csv', 'attendance.view', [asyncHandler(async (req, res) => {
  const range = assertDateRangeValues(typeof req.query.from === 'string' ? req.query.from : undefined, typeof req.query.to === 'string' ? req.query.to : undefined);
  const report = await attendanceReport({ from: range.from, to: range.to, employeeId: typeof req.query.employeeId === 'string' ? req.query.employeeId : undefined, shiftId: typeof req.query.shiftId === 'string' ? req.query.shiftId : undefined });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.send(attendanceReportCsv(report));
})]);
mount('get', '/attendance/exceptions', 'attendance.view', [asyncHandler(async (_req, res) => sendData(res, await closeout.listExceptions()))]);
mount('get', '/attendance/employees/:employeeId/history', 'attendance.view', [asyncHandler(async (req, res) => {
  sendData(res, await rest.employeeAttendanceHistory(param(req, 'employeeId'), typeof req.query.from === 'string' ? req.query.from : undefined, typeof req.query.to === 'string' ? req.query.to : undefined));
})]);
mount('get', '/attendance/:id', 'attendance.view', [asyncHandler(async (req, res) => sendData(res, await rest.getAttendance(param(req))))]);
mount('post', '/attendance/:id/force-close', 'attendance.decide', [validate({ body: z.object({ reason: z.string().min(1) }) }), asyncHandler(async (req, res) => sendData(res, await closeout.forceClose(param(req), req.body.reason, who(req))))]);
mount('post', '/attendance/:id/corrections', 'authenticated', [validate({ body: z.object({ requestedCheckOutAt: z.string(), reason: z.string().min(1), attachmentIds: z.array(z.string()).max(2).optional() }) }), asyncHandler(async (req, res) => sendData(res, await closeout.requestCorrection(who(req), param(req), req.body), undefined, 201))]);
mount('post', '/attendance/corrections/:id/decide', 'attendance.decide', [validate({ body: z.object({ decision: z.enum(['approved', 'rejected']) }) }), asyncHandler(async (req, res) => sendData(res, await closeout.decideCorrection(param(req), req.body.decision, who(req))))]);
mount('post', '/attendance/exceptions', 'authenticated', [validate({ body: z.object({ reason: z.string().min(1), selfieAttachmentId: z.string(), lat: z.number().optional(), lng: z.number().optional(), accuracy: z.number().optional() }) }), asyncHandler(async (req, res) => sendData(res, await closeout.requestExceptionalCheckIn(who(req), req.body), undefined, 201))]);
mount('post', '/attendance/exceptions/:id/decide', 'attendance.decide', [validate({ body: z.object({ decision: z.enum(['approved', 'rejected']) }) }), asyncHandler(async (req, res) => sendData(res, await closeout.decideExceptionalCheckIn(param(req), req.body.decision, who(req))))]);
mount('get', '/leave', ['attendance.view', 'attendance.decide'], [asyncHandler(async (_req, res) => sendData(res, await closeout.listLeave()))]);
mount('post', '/operational-authorizations', 'dispatch.override', [validate({ body: z.object({ employeeId: z.string(), reason: z.string().min(1), startsAt: z.string(), expiresAt: z.string() }) }), asyncHandler(async (req, res) => sendData(res, await closeout.createOperationalAuthorization(who(req), req.body), undefined, 201))]);
mount('post', '/operational-authorizations/:id/revoke', 'dispatch.override', [asyncHandler(async (req, res) => sendData(res, await closeout.revokeOperationalAuthorization(param(req), who(req))))]);
mount('post', '/attendance/closeout', 'attendance.decide', [asyncHandler(async (_req, res) => sendData(res, await closeout.runAttendanceCloseout()))]);
mount('get', '/driver/shift', 'authenticated', [asyncHandler(async (req, res) => sendData(res, await rest.driverShift(who(req))))]);
mount('get', '/driver/attendance', 'authenticated', [asyncHandler(async (req, res) => sendData(res, await rest.driverAttendance(who(req))))]);
mount('patch', '/leave/:id', 'attendance.decide', [validate({ body: z.object({ status: z.enum(['approved', 'rejected']) }) }), asyncHandler(async (req, res) => sendData(res, await rest.decideLeave(param(req), req.body.status, who(req))))]);
mount('get', '/presence', 'tracking.view', [asyncHandler(async (_req, res) => sendData(res, await rest.presence()))]);
mount('get', '/drivers/:id/locations', 'tracking.history', [asyncHandler(async (req, res) => sendData(res, await rest.locationHistory(param(req), {
  serviceId: typeof req.query.serviceId === 'string' ? req.query.serviceId : undefined,
  from: typeof req.query.from === 'string' ? req.query.from : undefined,
  to: typeof req.query.to === 'string' ? req.query.to : undefined,
  includeFlagged: req.query.includeFlagged === '1' || req.query.includeFlagged === 'true'
})))]);

mount('post', '/expense-categories', 'expenses.create', [validate({ body: z.object({ name: z.string(), ledgerCode: z.string() }) }), asyncHandler(async (req, res) => sendData(res, await rest.createExpenseCategory(req.body.name, req.body.ledgerCode), undefined, 201))]);
mount('post', '/expenses', 'expenses.create', [validate({ body: z.object({ categoryId: z.string(), amountMinor: z.number().int().positive(), description: z.string(), paidBy: z.string().optional(), receiptAttachmentIds: z.array(z.string()).max(6).optional() }) }), asyncHandler(async (req, res) => sendData(res, await rest.submitExpense(who(req), req.body), undefined, 201))]);
mount('get', '/expenses', ['expenses.create', 'expenses.approve', 'expenses.post'], [asyncHandler(async (req, res) => sendData(res, await rest.listExpenses(who(req), req.auth?.permissions ?? new Set(), Boolean(req.auth?.supportReadOnly))))]);
mount('get', '/expenses/:id', ['expenses.create', 'expenses.approve', 'expenses.post'], [asyncHandler(async (req, res) => sendData(res, await rest.getExpense(who(req), req.auth?.permissions ?? new Set(), param(req), Boolean(req.auth?.supportReadOnly))))]);
mount('post', '/recurring-expenses', 'expenses.create', [validate({ body: z.object({ categoryId: z.string(), amountMinor: z.number().int().positive(), description: z.string().min(1), dayOfMonth: z.number().int().min(1).max(28) }) }), asyncHandler(async (req, res) => sendData(res, await rest.createRecurringExpense(req.body), undefined, 201))]);
mount('get', '/recurring-expenses', 'expenses.create', [asyncHandler(async (_req, res) => sendData(res, await rest.listRecurringExpenses()))]);
mount('post', '/expenses/:id/approve', 'expenses.approve', [asyncHandler(async (req, res) => sendData(res, await rest.approveExpense(who(req), param(req))))]);
mount('post', '/expenses/:id/post', 'expenses.post', [asyncHandler(async (req, res) => sendData(res, await rest.postExpense(who(req), param(req))))]);
mount('post', '/suppliers', 'expenses.create', [validate({ body: z.object({ name: z.string(), phone: z.string().optional() }) }), asyncHandler(async (req, res) => sendData(res, await rest.createSupplier(req.body.name, req.body.phone), undefined, 201))]);
mount('get', '/suppliers', 'expenses.create', [asyncHandler(async (_req, res) => sendData(res, await rest.listSuppliers()))]);

mount('post', '/settlements', 'finance.settlements.create', [validate({ body: z.object({ driverId: z.string(), openItemIds: z.array(z.string()).min(1) }) }), asyncHandler(async (req, res) => sendData(res, await rest.createSettlement(who(req), req.body.driverId, req.body.openItemIds), undefined, 201))]);
mount('post', '/settlements/:id/decide', 'finance.settlements.approve', [validate({ body: z.object({ decision: z.enum(['approved', 'rejected']) }) }), asyncHandler(async (req, res) => sendData(res, await rest.decideSettlement(who(req), param(req), req.body.decision)))]);
mount('post', '/settlements/:id/post', 'finance.handover.receive', [asyncHandler(async (req, res) => sendData(res, await rest.postSettlement(who(req), param(req))))]);
mount('get', '/drivers/:id/account', 'finance.settlements.view', [asyncHandler(async (req, res) => sendData(res, await rest.driverAccount(param(req))))]);
mount('post', '/payroll', 'finance.journal.post', [validate({ body: z.object({ employeeId: z.string(), period: z.string(), amountMinor: z.number().int().positive() }) }), asyncHandler(async (req, res) => sendData(res, await rest.accruePayroll(who(req), req.body), undefined, 201))]);

mount('post', '/partners', 'finance.partners.manage', [validate({ body: z.object({ name: z.string(), basisPoints: z.number().int().optional() }) }), asyncHandler(async (req, res) => sendData(res, await rest.createPartner(req.body.name, req.body.basisPoints), undefined, 201))]);
mount('get', '/partners', 'finance.partners.manage', [asyncHandler(async (_req, res) => sendData(res, await rest.listPartners()))]);
mount('get', '/partners/:id', 'finance.partners.manage', [asyncHandler(async (req, res) => sendData(res, await rest.getPartner(param(req))))]);
mount('patch', '/partners/:id', 'finance.partners.manage', [validate({ body: z.object({ name: z.string().min(1).optional(), basisPoints: z.number().int().nonnegative().optional() }) }), asyncHandler(async (req, res) => sendData(res, await rest.updatePartner(param(req), req.body)))]);
mount('post', '/partners/:id/statements', 'finance.partners.manage', [validate({ body: z.object({ period: z.string() }) }), asyncHandler(async (req, res) => sendData(res, await rest.draftPartnerStatement(param(req), req.body.period), undefined, 201))]);
mount('post', '/statements/:id/pay', 'finance.partners.manage', [asyncHandler(async (req, res) => sendData(res, await rest.payPartnerStatement(who(req), param(req))))]);

mount('post', '/assets', 'assets.manage', [validate({ body: z.object({ categoryName: z.string(), tag: z.string(), name: z.string() }) }), asyncHandler(async (req, res) => sendData(res, await rest.createAsset(req.body), undefined, 201))]);
mount('get', '/assets', 'assets.manage', [asyncHandler(async (_req, res) => sendData(res, await rest.listAssets()))]);
mount('get', '/assets/:id', 'assets.manage', [asyncHandler(async (req, res) => sendData(res, await rest.getAsset(param(req))))]);
mount('patch', '/assets/:id', 'assets.manage', [validate({ body: z.object({ tag: z.string().min(1).optional(), name: z.string().min(1).optional() }) }), asyncHandler(async (req, res) => sendData(res, await rest.updateAsset(param(req), req.body)))]);
mount('post', '/assets/:id/photo', 'assets.manage', [validate({ body: z.object({ attachmentId: z.string().min(1) }) }), asyncHandler(async (req, res) => sendData(res, await setAssetPhoto(who(req), param(req), req.body.attachmentId)))]);
mount('delete', '/assets/:id/photo', 'assets.manage', [asyncHandler(async (req, res) => sendData(res, await setAssetPhoto(who(req), param(req), null)))]);
mount('post', '/assets/:id/move', 'assets.manage', [validate({ body: z.object({ version: z.number().int(), type: z.string(), toHolder: z.string().optional(), reason: z.string().optional() }) }), asyncHandler(async (req, res) => {
  if (req.body.type === 'dispose') throw new AppError('FORBIDDEN', 'Disposal uses the dispose action');
  sendData(res, await rest.moveAsset(who(req), param(req), req.body.version, req.body));
})]);
mount('post', '/assets/:id/dispose', 'assets.dispose', [validate({ body: z.object({ version: z.number().int(), reason: z.string().min(1) }) }), asyncHandler(async (req, res) => sendData(res, await rest.moveAsset(who(req), param(req), req.body.version, { type: 'dispose', reason: req.body.reason })))]);

mount('get', '/dashboard', ['services.view', 'services.create', 'dispatch.assign', 'finance.reports.view'], [asyncHandler(async (req, res) => {
  sendData(res, await rest.dashboard(req.auth?.permissions.has('finance.reports.view') ?? false));
})]);
mount('post', '/reports/daily', 'finance.reports.view', [validate({ body: z.object({ date: z.string() }) }), asyncHandler(async (req, res) => sendData(res, await rest.rebuildSummary(req.body.date)))]);
mount('get', '/ledger/trial-balance', 'finance.reports.view', [asyncHandler(async (_req, res) => sendData(res, await trialBalance()))]);
mount('get', '/ledger/accounts/:id', 'finance.reports.view', [asyncHandler(async (req, res) => sendData(res, await accountStatement(param(req))))]);
mount('post', '/ledger/journals', 'finance.journal.post', [validate({ body: z.object({ postingKey: z.string(), date: z.string(), description: z.string(), lines: z.array(z.object({ accountCode: z.string(), direction: z.enum(['debit', 'credit']), amountMinor: z.number().int().positive() })).min(2) }) }), asyncHandler(async (req, res) => {
  const result = await runIdempotent({ userId: who(req), key: idempotencyKey(req) }, hashRequest(req.body), async session => ({ statusCode: 201, body: await postJournal(session, { ...req.body, module: 'manual', sourceType: 'manual', sourceId: req.body.postingKey, postedBy: who(req) }) }));
  sendData(res, result.body, undefined, result.statusCode);
})]);
mount('post', '/ledger/transfers', 'finance.journal.post', [validate({ body: z.object({ from: z.string(), to: z.string(), amountMinor: z.number().int().positive(), date: z.string(), postingKey: z.string() }) }), asyncHandler(async (req, res) => sendData(res, await postBalancedJournal(who(req), { postingKey: req.body.postingKey, date: req.body.date, description: 'Account transfer', lines: [{ accountCode: req.body.to, direction: 'debit', amountMinor: req.body.amountMinor }, { accountCode: req.body.from, direction: 'credit', amountMinor: req.body.amountMinor }] }), undefined, 201))]);
mount('post', '/ledger/opening', 'finance.opening.post', [validate({ body: z.object({ accountCode: z.string(), amountMinor: z.number().int().positive(), date: z.string(), postingKey: z.string() }) }), asyncHandler(async (req, res) => sendData(res, await postBalancedJournal(who(req), { postingKey: req.body.postingKey, date: req.body.date, description: 'Opening balance', module: 'opening', sourceType: 'opening', lines: [{ accountCode: req.body.accountCode, direction: 'debit', amountMinor: req.body.amountMinor }, { accountCode: ACCOUNT.openingEquity, direction: 'credit', amountMinor: req.body.amountMinor }] }), undefined, 201))]);
mount('post', '/ledger/journals/:id/reverse', 'finance.reverse', [asyncHandler(async (req, res) => sendData(res, await (async () => {
  const { withTransaction } = await import('../../core/db/transaction');
  return withTransaction(session => reverseJournal(session, param(req), who(req), new Date().toISOString().slice(0, 10)));
})()))]);
mount('post', '/ledger/periods/:id/lock', 'finance.period.close', [asyncHandler(async (req, res) => sendData(res, await setPeriodStatus(param(req), 'locked')))]);
mount('post', '/ledger/periods/:id/unlock', 'finance.period.unlock', [asyncHandler(async (req, res) => sendData(res, await setPeriodStatus(param(req), 'open')))]);
mount('post', '/ledger/integrity', 'finance.integrity.run', [asyncHandler(async (_req, res) => sendData(res, await runIntegrity()))]);
mount('get', '/reports/services.csv', 'finance.reports.view', [asyncHandler(async (_req, res) => {
  const listed = await services.listServices();
  const rows = Array.isArray(listed) ? listed : listed.items;
  const lines = ['reference,status,paymentStatus,netMinor,civilDate'];
  for (const row of rows as Array<{ reference: string; status: string; paymentStatus: string; pricing?: { netMinor?: number }; civilDate: string }>) {
    lines.push([row.reference, row.status, row.paymentStatus, String(row.pricing?.netMinor ?? 0), row.civilDate].join(','));
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.send(lines.join('\n'));
})]);
mount('patch', '/company/policies', 'settings.manage', [asyncHandler(async (req, res) => sendData(res, await rest.updatePolicies(req.body ?? {})))]);
mount('get', '/company/storage', 'settings.manage', [asyncHandler(async (_req, res) => sendData(res, await companyStorageUsage()))]);
mount('post', '/company/logo', 'settings.manage', [validate({ body: z.object({ attachmentId: z.string().min(1) }) }), asyncHandler(async (req, res) => sendData(res, await setCompanyLogo(who(req), req.body.attachmentId)))]);
mount('delete', '/company/logo', 'settings.manage', [asyncHandler(async (req, res) => sendData(res, await setCompanyLogo(who(req), null)))]);
mount('post', '/files', 'authenticated', [validate({ body: z.object({ mime: z.string(), dataBase64: z.string().min(1), category: z.string().optional() }) }), asyncHandler(async (req, res) => sendData(res, await files.uploadFile(who(req), req.body), undefined, 201))]);
mount('post', '/files/upload', 'authenticated', [parseMultipart, asyncHandler(async (req, res) => {
  sendData(res, await saveIntakeMultipart(who(req), req), undefined, 201);
})]);
mount('delete', '/files/:id', 'authenticated', [asyncHandler(async (req, res) => {
  await discardUnownedUpload(who(req), param(req));
  sendData(res, { discarded: true });
})]);
mount('get', '/files/:id', 'authenticated', [asyncHandler(async (req, res) => {
  const file = await authorizeFileRead(who(req), param(req), req.auth?.permissions ?? new Set(), Boolean(req.auth?.supportReadOnly));
  await streamAuthorizedFile(req, res, file);
})]);
