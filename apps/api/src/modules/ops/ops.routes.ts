import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import { ACCOUNT, type PermissionKey } from '@vsp/shared';
import { AppError } from '../../core/errors';
import { asyncHandler } from '../../core/http/async-handler';
import { sendData } from '../../core/http/respond';
import { validate } from '../../core/validation/validate';
import { hashRequest, runIdempotent } from '../../core/idempotency/idempotency';
import { authenticate } from '../../core/auth/authenticate';
import { enforceSupportReadOnly, requirePermission } from '../../core/auth/http';
import { actorFrom } from '../access/directory';
import { registerJobHandler } from '../../core/queue/worker';
import { expireOffer } from './services';
import { generateDueRecurringExpenses, purgeOldLocations } from './rest';
import { Company } from '../access/models';
import { enqueueJob } from '../../core/queue/work-queue';
import { Job } from '../../core/queue/work-queue.model';
import { registerScheduledTask } from '../../core/queue/scheduler';
import * as master from './master';
import * as services from './services';
import * as rest from './rest';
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

export async function enqueueDailyCompanyJobs(): Promise<void> {
  const companies = await Company.find({ status: 'active' }).select('_id');
  const day = new Date().toISOString().slice(0, 10);
  for (const company of companies) {
    await enqueueJob({ type: 'tracking.purge', companyId: company._id, dedupKey: `purge:${day}:${String(company._id)}`, payload: {} });
    await enqueueJob({ type: 'ledger.integrity', companyId: company._id, dedupKey: `integrity:${day}:${String(company._id)}`, payload: {} });
    await enqueueJob({ type: 'expenses.recur', companyId: company._id, dedupKey: `recur:${day}:${String(company._id)}`, payload: {} });
  }
}

registerScheduledTask({
  name: 'daily-company-maintenance',
  everyMs: 60 * 60 * 1000,
  run: enqueueDailyCompanyJobs
});

export const opsRouteRegistry: { method: string; path: string; permission: string }[] = [];
type Guard = 'authenticated' | PermissionKey | PermissionKey[];

function mount(method: 'get' | 'post' | 'patch', path: string, permission: Guard, handlers: RequestHandler[]): void {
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

const point = z.object({ address: z.string().optional(), lat: z.number().optional(), lng: z.number().optional() });

export const opsRouter = Router();

mount('post', '/employees', 'employees.manage', [validate({ body: z.object({ name: z.string().min(1), phone: z.string().optional(), email: z.string().email().optional(), designation: z.string().optional() }) }), asyncHandler(async (req, res) => sendData(res, await master.createEmployee(req.body), undefined, 201))]);
mount('get', '/employees', 'employees.manage', [asyncHandler(async (req, res) => sendData(res, await master.listEmployees(typeof req.query.q === 'string' ? req.query.q : undefined)))]);
mount('post', '/drivers', 'drivers.create', [validate({ body: z.object({ name: z.string().min(1), phone: z.string().optional(), email: z.string().email().optional(), password: z.string().min(10).optional(), licenceNumber: z.string().optional(), capabilityTags: z.array(z.string()).optional() }) }), asyncHandler(async (req, res) => sendData(res, await master.createDriver(actorFrom(req.auth!), req.body), undefined, 201))]);
mount('get', '/drivers', 'employees.manage', [asyncHandler(async (req, res) => sendData(res, await master.listDrivers(Boolean(req.auth?.permissions.has('compensation.manage')))))]);
mount('get', '/drivers/:id', 'employees.manage', [asyncHandler(async (req, res) => sendData(res, await master.getDriver(param(req), Boolean(req.auth?.permissions.has('compensation.manage')))))]);
mount('patch', '/drivers/:id', 'employees.manage', [validate({ body: z.object({ name: z.string().min(1).optional(), phone: z.string().nullable().optional(), email: z.union([z.string().email(), z.literal('')]).nullable().optional(), licenceNumber: z.string().nullable().optional(), areaLabel: z.string().nullable().optional() }) }), asyncHandler(async (req, res) => sendData(res, await master.updateDriver(param(req), req.body)))]);
mount('patch', '/drivers/:id/dispatchable', 'employees.manage', [validate({ body: z.object({ dispatchable: z.boolean() }) }), asyncHandler(async (req, res) => sendData(res, await master.setDispatchable(param(req), req.body.dispatchable)))]);
mount('post', '/compensation', 'compensation.manage', [validate({ body: z.object({ employeeId: z.string(), type: z.string(), basisPoints: z.number().int().optional(), fixedMinor: z.number().int().optional(), salaryMinor: z.number().int().optional(), effectiveFrom: z.string() }) }), asyncHandler(async (req, res) => sendData(res, await master.addCompensation(req.body), undefined, 201))]);
mount('post', '/documents', 'employees.manage', [validate({ body: z.object({ ownerType: z.string(), ownerId: z.string(), documentType: z.string(), number: z.string().optional() }) }), asyncHandler(async (req, res) => sendData(res, await master.addDocument(req.body), undefined, 201))]);
mount('post', '/customers', 'customers.manage', [validate({ body: z.object({ name: z.string().min(1), phone: z.string().optional(), email: z.string().email().optional(), address: z.string().optional(), notes: z.string().optional(), isCreditCustomer: z.boolean().optional(), creditLimitMinor: z.number().int().optional() }) }), asyncHandler(async (req, res) => sendData(res, await master.createCustomer(req.body), undefined, 201))]);
mount('get', '/customers', 'customers.manage', [asyncHandler(async (req, res) => sendData(res, await master.listCustomers(typeof req.query.q === 'string' ? req.query.q : undefined)))]);
mount('get', '/customers/:id', 'customers.manage', [asyncHandler(async (req, res) => sendData(res, await master.getCustomer(param(req))))]);
mount('patch', '/customers/:id', 'customers.manage', [validate({ body: z.object({ name: z.string().min(1).optional(), phone: z.string().optional(), email: z.union([z.string().email(), z.literal('')]).optional(), address: z.string().optional(), notes: z.string().optional(), isCreditCustomer: z.boolean().optional(), creditLimitMinor: z.number().int().nullable().optional() }) }), asyncHandler(async (req, res) => sendData(res, await master.updateCustomer(param(req), req.body)))]);
mount('post', '/customers/:id/vehicles', 'customers.manage', [validate({ body: z.object({ plate: z.string().min(1), make: z.string().optional(), model: z.string().optional() }) }), asyncHandler(async (req, res) => sendData(res, await master.addCustomerVehicle(param(req), req.body), undefined, 201))]);
mount('post', '/catalogue/categories', 'catalogue.manage', [validate({ body: z.object({ name: z.string().min(1) }) }), asyncHandler(async (req, res) => sendData(res, await master.createCategory(req.body.name), undefined, 201))]);
mount('post', '/catalogue/types', 'catalogue.manage', [validate({ body: z.object({ categoryId: z.string(), name: z.string(), code: z.string(), pricing: z.object({ method: z.enum(['flat', 'per_km', 'callout_plus_distance']), defaultChargeMinor: z.number().int().nonnegative(), perKmMinor: z.number().int().nonnegative().optional() }), fields: z.array(z.object({ key: z.string(), label: z.string(), type: z.string(), required: z.boolean().optional() })).max(25).optional(), requirements: z.object({ pickup: z.boolean().optional(), destination: z.boolean().optional(), vehicle: z.boolean().optional(), equipmentTags: z.array(z.string()).optional() }).optional(), reviewRequired: z.boolean().optional() }) }), asyncHandler(async (req, res) => sendData(res, await master.publishType(req.body), undefined, 201))]);
mount('get', '/catalogue', 'services.create', [asyncHandler(async (_req, res) => sendData(res, await master.listCatalogue()))]);
mount('post', '/catalogue/seed', 'catalogue.manage', [asyncHandler(async (_req, res) => sendData(res, await master.seedDefaultCatalogue()))]);
mount('post', '/fleet/vehicles', 'fleet.manage', [validate({ body: z.object({ name: z.string(), registration: z.string(), make: z.string().optional(), model: z.string().optional(), capabilityTags: z.array(z.string()).optional() }) }), asyncHandler(async (req, res) => sendData(res, await master.createFleetVehicle(req.body), undefined, 201))]);
mount('get', '/fleet/vehicles', 'fleet.manage', [asyncHandler(async (_req, res) => sendData(res, await master.listFleetVehicles()))]);
mount('get', '/fleet/vehicles/:id', 'fleet.manage', [asyncHandler(async (req, res) => sendData(res, await master.getFleetVehicle(param(req))))]);
mount('patch', '/fleet/vehicles/:id', 'fleet.manage', [validate({ body: z.object({ name: z.string().min(1).optional(), registration: z.string().min(1).optional(), make: z.string().nullable().optional(), model: z.string().nullable().optional() }) }), asyncHandler(async (req, res) => sendData(res, await master.updateFleetVehicle(param(req), req.body)))]);
mount('post', '/fleet/vehicles/:id/maintenance', 'fleet.manage', [validate({ body: z.object({ type: z.string(), date: z.string(), description: z.string(), costMinor: z.number().int().optional() }) }), asyncHandler(async (req, res) => sendData(res, await rest.addMaintenance({ ...req.body, vehicleId: param(req) }), undefined, 201))]);
mount('post', '/fleet/vehicles/:id/incidents', 'fleet.manage', [validate({ body: z.object({ description: z.string().min(1), severity: z.enum(['low', 'medium', 'high']).optional(), occurredAt: z.string().optional() }) }), asyncHandler(async (req, res) => sendData(res, await rest.addIncident({ ...req.body, vehicleId: param(req) }), undefined, 201))]);
mount('get', '/fleet/vehicles/:id/incidents', 'fleet.manage', [asyncHandler(async (req, res) => sendData(res, await rest.listIncidents(param(req))))]);
mount('post', '/shifts', 'schedules.manage', [validate({ body: z.object({ name: z.string(), startMinutes: z.number().int(), endMinutes: z.number().int(), graceMinutes: z.number().int().optional() }) }), asyncHandler(async (req, res) => sendData(res, await master.createShift(req.body), undefined, 201))]);
mount('post', '/schedules', 'schedules.manage', [validate({ body: z.object({ employeeId: z.string(), date: z.string(), shiftId: z.string() }) }), asyncHandler(async (req, res) => sendData(res, await master.scheduleShift(req.body), undefined, 201))]);

mount('post', '/services', 'services.create', [validate({ body: z.object({ serviceTypeId: z.string(), customerId: z.string().optional(), customerVehicleId: z.string().optional(), distanceKm: z.number().nonnegative().optional(), discountMinor: z.number().int().nonnegative().optional(), attributes: z.record(z.string(), z.unknown()).optional(), location: point.optional(), destination: point.optional(), notes: z.string().optional() }) }), asyncHandler(async (req, res) => sendData(res, await services.createService(req.body), undefined, 201))]);
mount('get', '/services', 'services.create', [asyncHandler(async (req, res) => sendData(res, await services.listServices({ status: typeof req.query.status === 'string' ? req.query.status : undefined })))]);
mount('get', '/services/:id', 'services.create', [asyncHandler(async (req, res) => sendData(res, await services.getService(param(req))))]);
mount('post', '/services/:id/submit', 'services.edit', [validate({ body: z.object({ version: z.number().int() }) }), asyncHandler(async (req, res) => sendData(res, await services.submitService(param(req), req.body.version)))]);
mount('post', '/services/:id/cancel', 'services.cancel', [validate({ body: z.object({ version: z.number().int(), reason: z.string().min(1) }) }), asyncHandler(async (req, res) => sendData(res, await services.cancelService(param(req), req.body.version, req.body.reason)))]);
mount('get', '/services/:id/recommendations', 'dispatch.assign', [asyncHandler(async (req, res) => sendData(res, await services.recommendDrivers(param(req))))]);
mount('post', '/services/:id/assign', 'dispatch.assign', [validate({ body: z.object({ driverId: z.string(), version: z.number().int(), overrideReason: z.string().optional() }) }), asyncHandler(async (req, res) => sendData(res, await services.assignDriver(who(req), param(req), req.body.driverId, req.body.version, req.body.overrideReason)))]);
mount('post', '/services/:id/verify', 'services.review', [validate({ body: z.object({ version: z.number().int() }) }), asyncHandler(async (req, res) => sendData(res, await services.verifyService(who(req), param(req), req.body.version)))]);
mount('post', '/services/:id/payments', 'finance.payments.record', [validate({ body: z.object({ amountMinor: z.number().int().positive(), method: z.string(), receiverType: z.enum(['driver', 'company']), receiverId: z.string().optional(), sourceKey: z.string().optional(), confirmDuplicate: z.boolean().optional() }) }), asyncHandler(async (req, res) => {
  const result = await runIdempotent({ userId: who(req), key: idempotencyKey(req) }, hashRequest(req.body), async session => ({ statusCode: 201, body: await services.recordPayment(session, { ...req.body, serviceId: param(req), receiverId: req.body.receiverId ?? ACCOUNT.cash, actorId: who(req) }) }));
  sendData(res, result.body, undefined, result.statusCode);
})]);
mount('post', '/services/:id/refunds', 'finance.refund', [validate({ body: z.object({ amountMinor: z.number().int().positive() }) }), asyncHandler(async (req, res) => sendData(res, await services.refundService(who(req), param(req), req.body.amountMinor), undefined, 201))]);

mount('get', '/driver/services', 'authenticated', [asyncHandler(async (req, res) => {
  const profile = await services.driverForUser(who(req));
  sendData(res, await services.listServices({ driverId: String(profile._id) }));
})]);
mount('post', '/driver/assignments/:id/respond', 'authenticated', [validate({ body: z.object({ decision: z.enum(['accepted', 'rejected']), reason: z.string().optional() }) }), asyncHandler(async (req, res) => sendData(res, await services.respondToAssignment(who(req), param(req), req.body.decision, req.body.reason)))]);
mount('post', '/driver/services/:id/advance', 'authenticated', [validate({ body: z.object({ to: z.string(), version: z.number().int() }) }), asyncHandler(async (req, res) => sendData(res, await services.driverAdvance(who(req), param(req), req.body.to, req.body.version)))]);
mount('post', '/driver/services/:id/complete', 'authenticated', [validate({ body: z.object({ version: z.number().int(), payments: z.array(z.object({ sourceKey: z.string(), amountMinor: z.number().int().positive(), method: z.string(), receiverType: z.enum(['driver', 'company']) })).optional(), tips: z.array(z.object({ sourceKey: z.string(), amountMinor: z.number().int().positive(), custody: z.string().optional() })).optional() }) }), asyncHandler(async (req, res) => sendData(res, await services.completeService(who(req), { ...req.body, serviceId: param(req) })))]);
mount('post', '/driver/check-in', 'authenticated', [validate({ body: z.object({ lat: z.number().optional(), lng: z.number().optional(), accuracy: z.number().optional(), selfieAttachmentId: z.string().optional() }) }), asyncHandler(async (req, res) => sendData(res, await rest.checkIn(who(req), req.body), undefined, 201))]);
mount('post', '/driver/check-out', 'authenticated', [asyncHandler(async (req, res) => sendData(res, await rest.checkOut(who(req))))]);
mount('post', '/driver/heartbeat', 'authenticated', [validate({ body: z.object({ lat: z.number().optional(), lng: z.number().optional(), accuracy: z.number().optional() }) }), asyncHandler(async (req, res) => sendData(res, await rest.heartbeat(who(req), req.body)))]);
mount('get', '/driver/account', 'authenticated', [asyncHandler(async (req, res) => {
  const profile = await services.driverForUser(who(req));
  sendData(res, await rest.driverAccount(String(profile._id)));
})]);
mount('post', '/leave', 'authenticated', [validate({ body: z.object({ type: z.string(), from: z.string(), to: z.string(), reason: z.string().optional() }) }), asyncHandler(async (req, res) => sendData(res, await rest.requestLeave(who(req), req.body), undefined, 201))]);

mount('get', '/attendance', 'attendance.view', [asyncHandler(async (req, res) => sendData(res, await rest.listAttendance(typeof req.query.date === 'string' ? req.query.date : undefined)))]);
mount('patch', '/leave/:id', 'attendance.decide', [validate({ body: z.object({ status: z.enum(['approved', 'rejected']) }) }), asyncHandler(async (req, res) => sendData(res, await rest.decideLeave(param(req), req.body.status)))]);
mount('get', '/presence', 'tracking.view', [asyncHandler(async (_req, res) => sendData(res, await rest.presence()))]);
mount('get', '/drivers/:id/locations', 'tracking.history', [asyncHandler(async (req, res) => sendData(res, await rest.locationHistory(param(req))))]);

mount('post', '/expense-categories', 'expenses.create', [validate({ body: z.object({ name: z.string(), ledgerCode: z.string() }) }), asyncHandler(async (req, res) => sendData(res, await rest.createExpenseCategory(req.body.name, req.body.ledgerCode), undefined, 201))]);
mount('post', '/expenses', 'expenses.create', [validate({ body: z.object({ categoryId: z.string(), amountMinor: z.number().int().positive(), description: z.string(), paidBy: z.string().optional() }) }), asyncHandler(async (req, res) => sendData(res, await rest.submitExpense(req.body), undefined, 201))]);
mount('get', '/expenses', 'expenses.create', [asyncHandler(async (_req, res) => sendData(res, await rest.listExpenses()))]);
mount('post', '/recurring-expenses', 'expenses.create', [validate({ body: z.object({ categoryId: z.string(), amountMinor: z.number().int().positive(), description: z.string().min(1), dayOfMonth: z.number().int().min(1).max(28) }) }), asyncHandler(async (req, res) => sendData(res, await rest.createRecurringExpense(req.body), undefined, 201))]);
mount('get', '/recurring-expenses', 'expenses.create', [asyncHandler(async (_req, res) => sendData(res, await rest.listRecurringExpenses()))]);
mount('post', '/expenses/:id/approve', 'expenses.approve', [asyncHandler(async (req, res) => sendData(res, await rest.approveExpense(param(req))))]);
mount('post', '/expenses/:id/post', 'expenses.post', [asyncHandler(async (req, res) => sendData(res, await rest.postExpense(who(req), param(req))))]);
mount('post', '/suppliers', 'expenses.create', [validate({ body: z.object({ name: z.string(), phone: z.string().optional() }) }), asyncHandler(async (req, res) => sendData(res, await rest.createSupplier(req.body.name, req.body.phone), undefined, 201))]);
mount('get', '/suppliers', 'expenses.create', [asyncHandler(async (_req, res) => sendData(res, await rest.listSuppliers()))]);

mount('post', '/settlements', 'finance.settlements.create', [validate({ body: z.object({ driverId: z.string(), openItemIds: z.array(z.string()).min(1) }) }), asyncHandler(async (req, res) => sendData(res, await rest.createSettlement(req.body.driverId, req.body.openItemIds), undefined, 201))]);
mount('post', '/settlements/:id/decide', 'finance.settlements.approve', [validate({ body: z.object({ decision: z.enum(['approved', 'rejected']) }) }), asyncHandler(async (req, res) => sendData(res, await rest.decideSettlement(param(req), req.body.decision)))]);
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
mount('post', '/assets/:id/move', 'assets.manage', [validate({ body: z.object({ version: z.number().int(), type: z.string(), toHolder: z.string().optional(), reason: z.string().optional() }) }), asyncHandler(async (req, res) => {
  if (req.body.type === 'dispose') throw new AppError('FORBIDDEN', 'Disposal uses the dispose action');
  sendData(res, await rest.moveAsset(who(req), param(req), req.body.version, req.body));
})]);
mount('post', '/assets/:id/dispose', 'assets.dispose', [validate({ body: z.object({ version: z.number().int(), reason: z.string().min(1) }) }), asyncHandler(async (req, res) => sendData(res, await rest.moveAsset(who(req), param(req), req.body.version, { type: 'dispose', reason: req.body.reason })))]);

mount('get', '/dashboard', ['services.create', 'dispatch.assign', 'finance.reports.view'], [asyncHandler(async (req, res) => {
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
  const rows = await services.listServices();
  const lines = ['reference,status,paymentStatus,netMinor,civilDate'];
  for (const row of rows as Array<{ reference: string; status: string; paymentStatus: string; pricing?: { netMinor?: number }; civilDate: string }>) {
    lines.push([row.reference, row.status, row.paymentStatus, String(row.pricing?.netMinor ?? 0), row.civilDate].join(','));
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.send(lines.join('\n'));
})]);
mount('patch', '/company/policies', 'settings.manage', [asyncHandler(async (req, res) => sendData(res, await rest.updatePolicies(req.body ?? {})))]);
