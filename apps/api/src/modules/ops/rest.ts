import { Types, type ClientSession } from 'mongoose';
import { ACCOUNT, ExpenseStatus, SettlementStatus, TipStatus, derivePresence, lateMinutes, partnerAmount } from '@vsp/shared';
import { AppError, isDuplicateKeyError } from '../../core/errors';
import { requireTenantContext } from '../../core/db/tenant-context';
import { withTransaction } from '../../core/db/transaction';
import { writeAudit } from '../../core/audit/audit';
import { formatReference, nextSeq } from '../../core/counters/counters';
import { User } from '../access/models';
import { postJournal, profitForPeriod, trialBalance } from './ledger';
import { companyPolicies } from './master';
import {
  Asset,
  AssetCategory,
  AssetMovement,
  AttendanceSession,
  DailySummary,
  DriverLiveState,
  DriverOpenItem,
  DriverProfile,
  DriverSettlement,
  Employee,
  Expense,
  ExpenseCategory,
  FiscalPeriod,
  FleetVehicle,
  JournalLine,
  LeaveRequest,
  LocationHistory,
  Partner,
  ProfitShareStatement,
  RecurringExpense,
  ScheduleEntry,
  ServiceJob,
  Supplier,
  Tip,
  VehicleIncident,
  VehicleMaintenance
} from './models';
import { ServiceStatus } from '@vsp/shared';

function companyId(): Types.ObjectId {
  return requireTenantContext().companyId;
}
function today(): string {
  return new Date().toISOString().slice(0, 10);
}

async function employeeForUser(userId: string) {
  const user = await User.findById(userId);
  if (!user?.employeeId) throw AppError.notFound('No employee record is linked to this login');
  const employee = await Employee.findById(user.employeeId);
  if (!employee) throw AppError.notFound('No employee record is linked to this login');
  return employee;
}

export async function checkIn(userId: string, input: { lat?: number; lng?: number; accuracy?: number; selfieAttachmentId?: string }): Promise<unknown> {
  const employee = await employeeForUser(userId);
  const rules = await companyPolicies();
  if (rules.requireGps && (input.lat == null || input.lng == null)) throw new AppError('VALIDATION', 'This company requires a GPS fix at check-in');
  if (rules.requireSelfie && !input.selfieAttachmentId) throw new AppError('VALIDATION', 'This company requires a selfie at check-in');
  if (await AttendanceSession.findOne({ employeeId: employee._id, open: true })) throw new AppError('BUSINESS_RULE', 'This employee already has an open attendance session');
  const date = today();
  const schedule = await ScheduleEntry.findOne({ employeeId: employee._id, date });
  const snapshot = schedule?.shiftSnapshot as { startMinutes?: number; graceMinutes?: number } | undefined;
  const minutes = snapshot?.startMinutes != null ? lateMinutes(snapshot.startMinutes, new Date(), snapshot.graceMinutes ?? rules.graceMinutes) : 0;
  const created = await AttendanceSession.create({
    employeeId: employee._id,
    date,
    open: true,
    checkInAt: new Date(),
    checkInLocation: input.lat != null && input.lng != null ? { type: 'Point', coordinates: [input.lng, input.lat] } : null,
    checkInAccuracy: input.accuracy ?? null,
    selfieAttachmentId: input.selfieAttachmentId ?? null,
    lateMinutes: minutes,
    result: minutes > 0 ? 'late' : 'open'
  });
  const profile = await DriverProfile.findOne({ employeeId: employee._id });
  if (profile) await DriverLiveState.updateOne({ driverId: profile._id }, { $set: { attendanceSessionId: created._id, lastHeartbeatAt: new Date(), onBreak: false } }, { upsert: true });
  return { id: String(created._id), lateMinutes: minutes, date };
}

export async function checkOut(userId: string): Promise<unknown> {
  const employee = await employeeForUser(userId);
  const session = await AttendanceSession.findOneAndUpdate({ employeeId: employee._id, open: true }, { $set: { open: false, checkOutAt: new Date(), result: 'closed' } }, { new: true });
  if (!session) throw new AppError('BUSINESS_RULE', 'There is no open attendance session');
  return { id: String(session._id), checkOutAt: session.checkOutAt };
}

export async function listAttendance(date?: string): Promise<unknown[]> {
  const rows = await AttendanceSession.find(date ? { date } : {}).sort({ checkInAt: -1 }).limit(200);
  return rows.map(row => ({ id: String(row._id), employeeId: String(row.employeeId), date: row.date, open: row.open, checkInAt: row.checkInAt, checkOutAt: row.checkOutAt, lateMinutes: row.lateMinutes, result: row.result }));
}

export async function requestLeave(userId: string, input: { type: string; from: string; to: string; reason?: string }): Promise<unknown> {
  const employee = await employeeForUser(userId);
  const created = await LeaveRequest.create({ employeeId: employee._id, type: input.type, from: input.from, to: input.to, reason: input.reason ?? null, status: 'pending' });
  return { id: String(created._id), status: 'pending' };
}

export async function decideLeave(id: string, status: 'approved' | 'rejected'): Promise<unknown> {
  const row = await LeaveRequest.findOneAndUpdate({ _id: id, status: 'pending' }, { $set: { status } }, { new: true });
  if (!row) throw new AppError('INVALID_TRANSITION', 'This leave request is not pending');
  return { id, status };
}

export async function heartbeat(userId: string, input: { lat?: number; lng?: number; accuracy?: number; deviceId?: string }): Promise<unknown> {
  const employee = await employeeForUser(userId);
  const profile = await DriverProfile.findOne({ employeeId: employee._id });
  if (!profile) throw AppError.notFound('No driver profile is linked to this login');
  const now = new Date();
  const location = input.lat != null && input.lng != null ? { type: 'Point', coordinates: [input.lng, input.lat], accuracy: input.accuracy ?? null, recordedAt: now } : undefined;
  await DriverLiveState.findOneAndUpdate({ driverId: profile._id }, { $set: { lastHeartbeatAt: now, deviceId: input.deviceId ?? null, ...(location ? { location } : {}) } }, { upsert: true });
  if (location) await LocationHistory.create({ driverId: profile._id, coordinates: location.coordinates, accuracy: input.accuracy ?? null, recordedAt: now });
  return { at: now, located: Boolean(location) };
}

export async function presence(): Promise<unknown[]> {
  const rules = await companyPolicies();
  const profiles = await DriverProfile.find({}).limit(200);
  const states = await DriverLiveState.find({ driverId: { $in: profiles.map(profile => profile._id) } });
  const byDriver = new Map(states.map(state => [String(state.driverId), state]));
  const sessions = await AttendanceSession.find({ open: true });
  const checked = new Set(sessions.map(session => String(session.employeeId)));
  const employees = await Employee.find({ _id: { $in: profiles.map(profile => profile.employeeId) } });
  return profiles.map(profile => {
    const state = byDriver.get(String(profile._id));
    const heartbeatAge = state?.lastHeartbeatAt ? (Date.now() - state.lastHeartbeatAt.getTime()) / 1000 : null;
    const recorded = state?.location?.recordedAt ? new Date(state.location.recordedAt).getTime() : null;
    const status = derivePresence({
      heartbeatAgeSeconds: heartbeatAge,
      locationAgeSeconds: recorded ? (Date.now() - recorded) / 1000 : null,
      sessionActive: heartbeatAge != null && heartbeatAge <= rules.offlineAfterSeconds,
      checkedIn: checked.has(String(profile.employeeId)),
      onBreak: state?.onBreak ?? false,
      workState: (state?.workState as 'none' | 'assigned' | 'en_route' | 'arrived' | 'busy') ?? 'none',
      offlineAfterSeconds: rules.offlineAfterSeconds,
      staleAfterSeconds: rules.freshnessSeconds
    });
    return {
      driverId: String(profile._id),
      name: employees.find(employee => String(employee._id) === String(profile.employeeId))?.name,
      status,
      live: status !== 'off_duty' && status !== 'offline' && status !== 'logged_in',
      location: state?.location?.coordinates ? { lng: state.location.coordinates[0], lat: state.location.coordinates[1], recordedAt: state.location.recordedAt ?? null } : null,
      lastHeartbeatAt: state?.lastHeartbeatAt ?? null
    };
  });
}

export async function locationHistory(driverId: string): Promise<unknown[]> {
  const rows = await LocationHistory.find({ driverId }).sort({ recordedAt: -1 }).limit(200);
  return rows.map(row => ({ coordinates: row.coordinates, accuracy: row.accuracy, recordedAt: row.recordedAt }));
}

export async function purgeOldLocations(): Promise<number> {
  const rules = await companyPolicies();
  const cutoff = new Date(Date.now() - rules.locationRetentionDays * 24 * 60 * 60 * 1000);
  const result = await LocationHistory.deleteMany({ recordedAt: { $lt: cutoff } });
  return result.deletedCount ?? 0;
}

export async function createExpenseCategory(name: string, ledgerCode: string): Promise<unknown> {
  const created = await ExpenseCategory.create({ name, ledgerCode, active: true });
  return { id: String(created._id), name, ledgerCode };
}

export async function submitExpense(input: { categoryId: string; amountMinor: number; description: string; serviceId?: string; paidBy?: string }): Promise<unknown> {
  const number = formatReference('EXP', await nextSeq(companyId(), 'expense'));
  const created = await Expense.create({ number, categoryId: input.categoryId, amountMinor: input.amountMinor, date: today(), paidBy: input.paidBy ?? 'company_cash', description: input.description, serviceId: input.serviceId ?? null, status: ExpenseStatus.Submitted });
  return { id: String(created._id), number, status: created.status };
}

export async function listExpenses(): Promise<unknown[]> {
  const rows = await Expense.find({}).sort({ createdAt: -1 }).limit(100);
  return rows.map(row => ({ id: String(row._id), number: row.number, amountMinor: row.amountMinor, description: row.description, status: row.status, date: row.date }));
}

export async function approveExpense(id: string): Promise<unknown> {
  const expense = await Expense.findOneAndUpdate({ _id: id, status: ExpenseStatus.Submitted }, { $set: { status: ExpenseStatus.Approved } }, { new: true });
  if (!expense) throw new AppError('INVALID_TRANSITION', 'Only a submitted expense can be approved');
  return { id, status: expense.status };
}

export async function postExpense(who: string, id: string): Promise<unknown> {
  return withTransaction(async session => {
    const expense = await Expense.findOneAndUpdate({ _id: id, status: ExpenseStatus.Approved }, { $set: { status: ExpenseStatus.Posted } }, { session, new: true });
    if (!expense) throw new AppError('INVALID_TRANSITION', 'Only an approved expense can be posted');
    const category = await ExpenseCategory.findById(expense.categoryId).session(session);
    const journal = await postJournal(session, {
      postingKey: `expense:${id}:post`,
      date: expense.date,
      module: 'expenses',
      sourceType: 'expense',
      sourceId: id,
      description: expense.description,
      postedBy: who,
      lines: [
        { accountCode: category?.ledgerCode ?? ACCOUNT.otherExpense, direction: 'debit', amountMinor: expense.amountMinor },
        { accountCode: expense.paidBy === 'supplier_credit' ? ACCOUNT.accountsPayable : ACCOUNT.cash, direction: 'credit', amountMinor: expense.amountMinor }
      ]
    });
    await Expense.updateOne({ _id: expense._id }, { $set: { journalId: journal.id } }, { session });
    return { id, journalId: journal.id };
  });
}

export async function createSupplier(name: string, phone?: string): Promise<unknown> {
  const created = await Supplier.create({ name, phone: phone ?? null, active: true });
  return { id: String(created._id), name };
}

export async function listSuppliers(): Promise<unknown[]> {
  return (await Supplier.find({ active: true }).limit(100)).map(row => ({ id: String(row._id), name: row.name, phone: row.phone }));
}

export async function createSettlement(driverId: string, openItemIds: string[]): Promise<unknown> {
  return withTransaction(async session => {
    let companyOwes = 0;
    let driverOwes = 0;
    const lines: { openItemId: string; appliedMinor: number }[] = [];
    for (const id of openItemIds) {
      const item = await DriverOpenItem.findById(id).session(session);
      if (!item || String(item.driverId) !== driverId || item.status !== 'open') throw new AppError('OPEN_ITEM_UNAVAILABLE', 'An open item is not available');
      const apply = item.amountMinor - item.settledMinor - item.reservedMinor;
      if (apply <= 0) throw new AppError('OPEN_ITEM_UNAVAILABLE', 'An open item has nothing left to settle');
      const reserved = await DriverOpenItem.findOneAndUpdate(
        { _id: item._id, status: 'open', $expr: { $lte: [{ $add: ['$settledMinor', '$reservedMinor', apply] }, '$amountMinor'] } },
        { $inc: { reservedMinor: apply } },
        { session, new: true }
      );
      if (!reserved) throw new AppError('OPEN_ITEM_UNAVAILABLE', 'An open item was reserved by another settlement');
      lines.push({ openItemId: id, appliedMinor: apply });
      if (item.direction === 'company_owes') companyOwes += apply;
      else driverOwes += apply;
    }
    const net = companyOwes - driverOwes;
    const number = formatReference('SET', await nextSeq(companyId(), 'settlement'));
    const created = await DriverSettlement.create(
      [{ number, type: net >= 0 ? 'payout' : 'cash_handover', driverId, lines, netMinor: Math.abs(net), direction: net >= 0 ? 'pay_driver' : 'collect_cash', status: SettlementStatus.PendingApproval, version: 0 }] as any,
      { session, ordered: true }
    );
    return { id: String((created[0] as { _id: unknown })._id), number, netMinor: Math.abs(net), direction: net >= 0 ? 'pay_driver' : 'collect_cash', status: SettlementStatus.PendingApproval };
  });
}

export async function decideSettlement(id: string, decision: 'approved' | 'rejected'): Promise<unknown> {
  return withTransaction(async session => {
    const settlement = await DriverSettlement.findById(id).session(session);
    if (!settlement || settlement.status !== SettlementStatus.PendingApproval) throw new AppError('INVALID_TRANSITION', 'This settlement is not awaiting approval');
    if (decision === 'rejected') {
      for (const line of settlement.lines) await DriverOpenItem.updateOne({ _id: line.openItemId }, { $inc: { reservedMinor: -line.appliedMinor } }, { session });
      await DriverSettlement.updateOne({ _id: settlement._id }, { $set: { status: SettlementStatus.Rejected } }, { session });
      return { id, status: SettlementStatus.Rejected };
    }
    await DriverSettlement.updateOne({ _id: settlement._id }, { $set: { status: SettlementStatus.Approved } }, { session });
    return { id, status: SettlementStatus.Approved };
  });
}

export async function postSettlement(who: string, id: string): Promise<unknown> {
  return withTransaction(async (session: ClientSession) => {
    const settlement = await DriverSettlement.findOneAndUpdate({ _id: id, status: SettlementStatus.Approved }, { $set: { status: SettlementStatus.Posted } }, { session, new: true });
    if (!settlement) throw new AppError('INVALID_TRANSITION', 'Only an approved settlement can be posted');
    const journal = await postJournal(session, {
      postingKey: `settlement:${id}:post`,
      date: today(),
      module: 'settlements',
      sourceType: 'settlement',
      sourceId: id,
      description: `Settlement ${settlement.number}`,
      postedBy: who,
      lines: [
        { accountCode: settlement.direction === 'pay_driver' ? ACCOUNT.commissionPayable : ACCOUNT.cash, direction: 'debit', amountMinor: settlement.netMinor, partyType: 'driver', partyId: String(settlement.driverId) },
        { accountCode: settlement.direction === 'pay_driver' ? ACCOUNT.cash : ACCOUNT.driverClearing, direction: 'credit', amountMinor: settlement.netMinor, partyType: 'driver', partyId: String(settlement.driverId) }
      ]
    });
    for (const line of settlement.lines) {
      const item = await DriverOpenItem.findOneAndUpdate({ _id: line.openItemId, reservedMinor: { $gte: line.appliedMinor } }, { $inc: { reservedMinor: -line.appliedMinor, settledMinor: line.appliedMinor } }, { session, new: true });
      if (!item) throw new AppError('OPEN_ITEM_UNAVAILABLE', 'A reserved item could not be settled');
      if (item.settledMinor >= item.amountMinor) await DriverOpenItem.updateOne({ _id: item._id }, { $set: { status: 'settled' } }, { session });
      if (item.kind === 'tip_payable') await Tip.updateOne({ _id: item.sourceId }, { $set: { status: TipStatus.Paid } }, { session });
    }
    await DriverSettlement.updateOne({ _id: settlement._id }, { $set: { journalId: journal.id } }, { session });
    await writeAudit(session, { action: 'settlement.post', entityType: 'driver_settlement', entityId: id, after: { journalId: journal.id } });
    return { id, journalId: journal.id, status: SettlementStatus.Posted };
  });
}

export async function driverAccount(driverId: string): Promise<unknown> {
  const items = await DriverOpenItem.find({ driverId }).sort({ date: -1 }).limit(200);
  const open = items.filter(item => item.status === 'open');
  const companyOwes = open.filter(item => item.direction === 'company_owes').reduce((sum, item) => sum + item.amountMinor - item.settledMinor - item.reservedMinor, 0);
  const driverOwes = open.filter(item => item.direction === 'driver_owes').reduce((sum, item) => sum + item.amountMinor - item.settledMinor - item.reservedMinor, 0);
  return { driverId, companyOwesMinor: companyOwes, driverOwesMinor: driverOwes, netMinor: companyOwes - driverOwes, items: items.map(item => ({ id: String(item._id), kind: item.kind, direction: item.direction, amountMinor: item.amountMinor, settledMinor: item.settledMinor, reservedMinor: item.reservedMinor, status: item.status })) };
}

export async function createPartner(name: string, basisPoints = 200): Promise<unknown> {
  const created = await Partner.create({ name, basisPoints, carriedLossMinor: 0, active: true });
  return { id: String(created._id), name, basisPoints, basis: 'operating_profit' };
}

export async function listPartners(): Promise<unknown[]> {
  return (await Partner.find({}).limit(100)).map(row => ({ id: String(row._id), name: row.name, basisPoints: row.basisPoints, carriedLossMinor: row.carriedLossMinor }));
}

export async function getPartner(id: string): Promise<unknown> {
  const row = await Partner.findById(id);
  if (!row) throw AppError.notFound();
  return { id: String(row._id), name: row.name, basisPoints: row.basisPoints, carriedLossMinor: row.carriedLossMinor, active: row.active };
}

export async function updatePartner(id: string, input: { name?: string; basisPoints?: number }): Promise<unknown> {
  const row = await Partner.findById(id);
  if (!row) throw AppError.notFound();
  if (input.name !== undefined) row.name = input.name.trim();
  if (input.basisPoints !== undefined) row.basisPoints = input.basisPoints;
  await row.save();
  return getPartner(id);
}

export async function draftPartnerStatement(partnerId: string, period: string): Promise<unknown> {
  const partner = await Partner.findById(partnerId);
  if (!partner) throw AppError.notFound();
  const fiscal = await FiscalPeriod.findOne({ period });
  if (!fiscal || fiscal.status !== 'locked') throw new AppError('PERIOD_NOT_LOCKED', 'A partner statement can be drafted only for a locked period');
  const profit = await profitForPeriod(period);
  const share = partnerAmount(profit.profitMinor, partner.carriedLossMinor, partner.basisPoints);
  const existing = await ProfitShareStatement.findOne({ partnerId, period });
  if (existing) return { id: String(existing._id), amountMinor: existing.amountMinor, baseMinor: existing.baseMinor, inputs: existing.inputs, status: existing.status };
  const created = await ProfitShareStatement.create({ partnerId, period, inputs: { ...profit, ...share, basis: 'operating_profit' }, baseMinor: share.baseMinor, amountMinor: share.amountMinor, status: 'draft' });
  return { id: String(created._id), ...share, status: 'draft' };
}

export async function payPartnerStatement(who: string, id: string): Promise<unknown> {
  return withTransaction(async session => {
    const statement = await ProfitShareStatement.findById(id).session(session);
    if (!statement || statement.status === 'paid' || statement.amountMinor <= 0) throw new AppError('BUSINESS_RULE', 'This statement cannot be paid');
    await postJournal(session, {
      postingKey: `partner:${id}:accrue`,
      date: today(),
      module: 'partners',
      sourceType: 'profit_share',
      sourceId: id,
      description: `Partner share ${statement.period}`,
      postedBy: who,
      lines: [
        { accountCode: ACCOUNT.partnerDistribution, direction: 'debit', amountMinor: statement.amountMinor, partyType: 'partner', partyId: String(statement.partnerId) },
        { accountCode: ACCOUNT.partnerPayable, direction: 'credit', amountMinor: statement.amountMinor, partyType: 'partner', partyId: String(statement.partnerId) }
      ]
    });
    const payment = await postJournal(session, {
      postingKey: `partner:${id}:pay`,
      date: today(),
      module: 'partners',
      sourceType: 'profit_share',
      sourceId: id,
      description: `Partner payment ${statement.period}`,
      postedBy: who,
      lines: [
        { accountCode: ACCOUNT.partnerPayable, direction: 'debit', amountMinor: statement.amountMinor },
        { accountCode: ACCOUNT.cash, direction: 'credit', amountMinor: statement.amountMinor }
      ]
    });
    await ProfitShareStatement.updateOne({ _id: statement._id }, { $set: { status: 'paid', journalId: payment.id } }, { session });
    return { id, journalId: payment.id };
  });
}

export async function createAsset(input: { categoryName: string; tag: string; name: string }): Promise<unknown> {
  let category = await AssetCategory.findOne({ name: input.categoryName });
  if (!category) category = await AssetCategory.create({ name: input.categoryName, trackingMode: 'serialised' });
  const created = await Asset.create({ categoryId: category._id, tag: input.tag, name: input.name, quantity: 1, status: 'in_store', version: 0 });
  return { id: String(created._id), tag: created.tag };
}

export async function moveAsset(who: string, assetId: string, version: number, input: { type: string; toHolder?: string; reason?: string }): Promise<unknown> {
  return withTransaction(async session => {
    const asset = await Asset.findById(assetId).session(session);
    if (!asset || asset.version !== version) throw new AppError('STALE_VERSION', 'The asset changed');
    const status = input.type === 'dispose' ? 'disposed' : 'assigned';
    const updated = await Asset.findOneAndUpdate({ _id: asset._id, version }, { $set: { status, holderId: input.type === 'dispose' ? null : input.toHolder ?? null }, $inc: { version: 1 } }, { session });
    if (!updated) throw new AppError('CONFLICT', 'The asset changed');
    await AssetMovement.create([{ assetId: asset._id, type: input.type, fromHolder: asset.holderId, toHolder: input.toHolder ?? null, quantity: 1, reason: input.reason ?? null, actorId: who, at: new Date() }] as any, { session, ordered: true });
    await writeAudit(session, { action: 'asset.move', entityType: 'asset', entityId: assetId, after: input });
    return { id: assetId, status };
  });
}

export async function listAssets(): Promise<unknown[]> {
  return (await Asset.find({}).limit(200)).map(row => ({ id: String(row._id), tag: row.tag, name: row.name, status: row.status, holderId: row.holderId, version: row.version }));
}

export async function getAsset(id: string): Promise<unknown> {
  const row = await Asset.findById(id);
  if (!row) throw AppError.notFound();
  return { id: String(row._id), tag: row.tag, name: row.name, status: row.status, holderId: row.holderId, version: row.version };
}

export async function updateAsset(id: string, input: { tag?: string; name?: string }): Promise<unknown> {
  const row = await Asset.findById(id);
  if (!row) throw AppError.notFound();
  if (input.tag !== undefined) row.tag = input.tag.trim();
  if (input.name !== undefined) row.name = input.name.trim();
  try {
    await row.save();
  } catch (err) {
    if (isDuplicateKeyError(err)) throw new AppError('DUPLICATE', 'That asset tag is already in use');
    throw err;
  }
  return getAsset(id);
}

export async function addIncident(input: { vehicleId: string; description: string; severity?: string; occurredAt?: string }): Promise<unknown> {
  if (!(await FleetVehicle.findById(input.vehicleId))) throw AppError.notFound();
  const created = await VehicleIncident.create({
    vehicleId: input.vehicleId,
    description: input.description.trim(),
    severity: input.severity ?? 'low',
    occurredAt: input.occurredAt ? new Date(input.occurredAt) : new Date()
  });
  return { id: String(created._id), severity: created.severity };
}

export async function listIncidents(vehicleId: string): Promise<unknown[]> {
  const rows = await VehicleIncident.find({ vehicleId }).sort({ occurredAt: -1 }).limit(100);
  return rows.map(row => ({ id: String(row._id), description: row.description, severity: row.severity, occurredAt: row.occurredAt }));
}

export async function createRecurringExpense(input: { categoryId: string; amountMinor: number; description: string; dayOfMonth: number }): Promise<unknown> {
  if (!(await ExpenseCategory.findById(input.categoryId))) throw AppError.notFound();
  const created = await RecurringExpense.create({ ...input, active: true });
  return { id: String(created._id) };
}

export async function listRecurringExpenses(): Promise<unknown[]> {
  const rows = await RecurringExpense.find({ active: true }).limit(100);
  return rows.map(row => ({ id: String(row._id), description: row.description, amountMinor: row.amountMinor, dayOfMonth: row.dayOfMonth }));
}

/** Create this month's expense once for each recurring definition whose day has arrived. */
export async function generateDueRecurringExpenses(): Promise<number> {
  const day = new Date().getUTCDate();
  const month = new Date().toISOString().slice(0, 7);
  const due = await RecurringExpense.find({ active: true, dayOfMonth: { $lte: day } }).limit(200);
  let created = 0;
  for (const item of due) {
    const marker = `recurring:${String(item._id)}:${month}`;
    const existing = await Expense.findOne({ description: marker });
    if (existing) continue;
    await Expense.create({
      number: formatReference('EXP', await nextSeq(companyId(), 'expense')),
      categoryId: item.categoryId,
      amountMinor: item.amountMinor,
      date: today(),
      paidBy: 'company_cash',
      description: marker,
      serviceId: null,
      status: ExpenseStatus.Submitted
    });
    created += 1;
  }
  return created;
}

export async function addMaintenance(input: { vehicleId: string; type: string; date: string; description: string; costMinor?: number }): Promise<unknown> {
  if (!(await FleetVehicle.findById(input.vehicleId))) throw AppError.notFound();
  const created = await VehicleMaintenance.create({ vehicleId: input.vehicleId, type: input.type, date: new Date(input.date), description: input.description, costMinor: input.costMinor ?? 0 });
  return { id: String(created._id) };
}

export async function dashboard(includeFinance = true): Promise<unknown> {
  const [services, drivers, openItems, trial, expenses] = await Promise.all([
    ServiceJob.aggregate<{ _id: string; count: number }>([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    DriverProfile.countDocuments({ dispatchable: true }),
    includeFinance ? DriverOpenItem.find({ status: 'open' }).limit(500) : Promise.resolve([]),
    includeFinance ? trialBalance() : Promise.resolve(null),
    Expense.countDocuments({ status: ExpenseStatus.Submitted })
  ]);
  return {
    servicesByStatus: Object.fromEntries(services.map(row => [row._id, row.count])),
    dispatchableDrivers: drivers,
    expensesAwaitingApproval: expenses,
    ...(includeFinance
      ? {
          driverBalances: {
            companyOwesMinor: openItems.filter(item => item.direction === 'company_owes').reduce((sum, item) => sum + item.amountMinor - item.settledMinor, 0),
            driverOwesMinor: openItems.filter(item => item.direction === 'driver_owes').reduce((sum, item) => sum + item.amountMinor - item.settledMinor, 0)
          },
          trialBalance: trial
        }
      : {})
  };
}

export async function rebuildSummary(date: string): Promise<unknown> {
  const completed = await ServiceJob.countDocuments({ civilDate: date, status: ServiceStatus.Completed });
  const revenue = await JournalLine.aggregate<{ total: number }>([{ $match: { accountCode: ACCOUNT.revenue, date, direction: 'credit' } }, { $group: { _id: null, total: { $sum: '$amountMinor' } } }]);
  const summary = { date, servicesCompleted: completed, revenueMinor: revenue[0]?.total ?? 0, receiptsMinor: 0, expensesMinor: 0 };
  await DailySummary.findOneAndUpdate({ date }, { $set: summary }, { upsert: true });
  return summary;
}

export async function updatePolicies(patch: Record<string, unknown>): Promise<unknown> {
  const { Company } = await import('../access/models');
  const { readPolicies } = await import('./policies');
  const company = await Company.findById(companyId());
  if (!company) throw AppError.notFound();
  const next = readPolicies({ ...readPolicies(company.policies), ...patch });
  company.policies = next as unknown as Record<string, unknown>;
  company.markModified('policies');
  await company.save();
  return next;
}

export async function accruePayroll(who: string, input: { employeeId: string; period: string; amountMinor: number }): Promise<unknown> {
  if (!(await Employee.findById(input.employeeId))) throw AppError.notFound();
  const journal = await postJournalDirect(who, input);
  return journal;
}

async function postJournalDirect(who: string, input: { employeeId: string; period: string; amountMinor: number }) {
  const { withTransaction: txn } = await import('../../core/db/transaction');
  return txn(session =>
    postJournal(session, {
      postingKey: `payroll:${input.employeeId}:${input.period}`,
      date: `${input.period}-01`,
      module: 'payroll',
      sourceType: 'payroll',
      sourceId: `${input.employeeId}:${input.period}`,
      description: `Payroll accrual ${input.period}`,
      postedBy: who,
      lines: [
        { accountCode: ACCOUNT.salaries, direction: 'debit', amountMinor: input.amountMinor, partyType: 'employee', partyId: input.employeeId },
        { accountCode: ACCOUNT.salariesPayable, direction: 'credit', amountMinor: input.amountMinor, partyType: 'employee', partyId: input.employeeId }
      ]
    })
  );
}
