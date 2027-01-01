import { Types, type ClientSession } from 'mongoose';
import { MAX_CUSTOM_FIELDS, priceService, type PricingMethod } from '@vsp/shared';
import { AppError, isDuplicateKeyError } from '../../core/errors';
import { withTransaction } from '../../core/db/transaction';
import { writeAudit } from '../../core/audit/audit';
import { formatReference, nextSeq } from '../../core/counters/counters';
import { Role, User } from '../access/models';
import { notifyDriver } from '../notifications/business-events';
import { requireTenantContext } from '../../core/db/tenant-context';
import { provisionAccountInSession } from '../access/directory';
import type { CeilingActor } from '../access/grant-ceiling';
import { hashPassword } from '../access/crypto';
import { normalizePhone } from '../access/phone';
import {
  assertDriverContactAvailable,
  DUPLICATE_EMAIL_MESSAGE,
  DUPLICATE_PHONE_MESSAGE,
  normalizeContact
} from './driver-identity';
import {
  CompensationAgreement,
  Customer,
  CustomerVehicle,
  DriverProfile,
  Employee,
  FleetVehicle,
  RecordedDocument,
  ScheduleEntry,
  ServiceCategory,
  ServiceType,
  ServiceTypeVersion,
  Shift
} from './models';
import { readPolicies } from './policies';
import { Company } from '../access/models';

function companyId(): Types.ObjectId {
  return requireTenantContext().companyId;
}

export async function createEmployee(
  input: { name: string; phone?: string; email?: string; designation?: string; department?: string; joiningDate?: string; leavingDate?: string },
  session?: ClientSession,
  assignedCode?: string
): Promise<{ id: string; code: string; name: string }> {
  const contact = normalizeContact(input);
  await assertDriverContactAvailable(contact, {}, session);
  const code = assignedCode ?? formatReference('EMP', await nextSeq(companyId(), 'employee'));
  const write = async (active: ClientSession) => {
    const created = await Employee.create(
      [
        {
          code,
          name: input.name.trim(),
          phone: contact.phone,
          phoneNormalized: contact.phoneNormalized,
          email: contact.email,
          designation: input.designation ?? null,
          department: input.department ?? null,
          joiningDate: input.joiningDate ? new Date(`${input.joiningDate}T00:00:00.000Z`) : null,
          leavingDate: input.leavingDate ? new Date(`${input.leavingDate}T00:00:00.000Z`) : null,
          employmentStatus: 'active'
        }
      ] as any,
      { session: active, ordered: true }
    );
    const employee = created[0] as { _id: Types.ObjectId };
    await writeAudit(active, { action: 'employee.create', entityType: 'employee', entityId: String(employee._id), after: { code } });
    return { id: String(employee._id), code, name: input.name.trim() };
  };
  try {
    return session ? await write(session) : await withTransaction(write);
  } catch (err) {
    if (isDuplicateKeyError(err)) throw new AppError('DUPLICATE', contact.phoneNormalized ? DUPLICATE_PHONE_MESSAGE : DUPLICATE_EMAIL_MESSAGE);
    throw err;
  }
}

export async function listEmployees(q?: string, page?: { paginated: boolean; limit: number; cursor?: string }): Promise<unknown[] | { items: unknown[]; nextCursor: string | null; hasMore: boolean }> {
  const { cursorFilter, pageResult } = await import('../../core/http/list-query');
  const filter: Record<string, unknown> = { ...cursorFilter(page?.cursor) };
  if (q) filter.name = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const rows = await Employee.find(filter).sort({ createdAt: -1, _id: -1 }).limit(page?.paginated ? page.limit + 1 : 100);
  const mapped = (page?.paginated ? pageResult(rows, page.limit).items : rows).map(row => ({
    id: String(row._id),
    code: row.code,
    name: row.name,
    phone: row.phone,
    email: row.email,
    designation: row.designation,
    joiningDate: row.joiningDate ? row.joiningDate.toISOString().slice(0, 10) : null,
    leavingDate: row.leavingDate ? row.leavingDate.toISOString().slice(0, 10) : null,
    employmentStatus: row.employmentStatus,
    userId: row.userId ? String(row.userId) : null,
    photoAttachmentId: row.photoAttachmentId ? String(row.photoAttachmentId) : null
  }));
  if (!page?.paginated) return mapped;
  const paged = pageResult(rows, page.limit);
  return { items: mapped, nextCursor: paged.nextCursor, hasMore: paged.hasMore };
}

export async function createDriver(
  actor: CeilingActor,
  input: { name: string; phone?: string; email?: string; password?: string; licenceNumber?: string; licenceExpiry?: string; capabilityTags?: string[]; areaLabel?: string; joiningDate?: string; leavingDate?: string },
  session?: ClientSession
): Promise<unknown> {
  if (input.joiningDate && input.leavingDate && input.leavingDate < input.joiningDate) {
    throw new AppError('VALIDATION', 'Leaving date cannot be before joining date');
  }
  const contact = normalizeContact(input);
  const role = input.email ? await Role.findOne({ name: 'Driver', isSystemTemplate: true }) : null;
  if (input.email && !role) throw new AppError('BUSINESS_RULE', 'The Driver role template is missing');
  const passwordHash = input.password ? await hashPassword(input.password) : null;
  const maxLiveServices = (await companyPolicies()).defaultMaxLiveServices;
  const employeeCode = formatReference('EMP', await nextSeq(companyId(), 'employee'));

  const write = async (active: ClientSession) => {
    await assertDriverContactAvailable(contact, {}, active);
    const employee = await createEmployee(
      {
        name: input.name,
        phone: contact.phone ?? undefined,
        email: contact.email ?? undefined,
        designation: 'Driver',
        joiningDate: input.joiningDate,
        leavingDate: input.leavingDate
      },
      active,
      employeeCode
    );
    const profiles = await DriverProfile.create(
      [
        {
          employeeId: employee.id,
          licenceNumber: input.licenceNumber ?? null,
          licenceExpiry: input.licenceExpiry ? new Date(input.licenceExpiry) : null,
          capabilityTags: input.capabilityTags ?? [],
          areaLabel: input.areaLabel ?? null,
          dispatchable: true,
          maxLiveServices,
          liveServiceCount: 0
        }
      ] as any,
      { session: active, ordered: true }
    );
    const profile = profiles[0] as { _id: Types.ObjectId };
    await writeAudit(active, { action: 'driver.create', entityType: 'driver_profile', entityId: String(profile._id), after: { employeeId: employee.id } });
    const created = { id: String(profile._id), employeeId: employee.id, code: employee.code, name: employee.name };
    if (!input.email || !role) return created;
    const account = await provisionAccountInSession(
      actor,
      {
        name: input.name,
        email: contact.email ?? undefined,
        phone: contact.phone ?? undefined,
        roleId: String(role._id),
        password: input.password,
        passwordHash
      },
      active
    );
    if (account.user) {
      await User.updateOne({ _id: account.user.id }, { $set: { employeeId: employee.id } }, { session: active });
      await Employee.updateOne({ _id: employee.id }, { $set: { userId: account.user.id } }, { session: active });
    }
    return { ...created, user: account.user, devToken: account.devToken ?? null };
  };

  try {
    return session ? await write(session) : await withTransaction(write);
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      throw new AppError('DUPLICATE', contact.phoneNormalized ? DUPLICATE_PHONE_MESSAGE : DUPLICATE_EMAIL_MESSAGE);
    }
    throw err;
  }
}

export async function listDrivers(includePay: boolean, page?: { paginated: boolean; limit: number; cursor?: string }): Promise<unknown[] | { items: unknown[]; nextCursor: string | null; hasMore: boolean }> {
  const { cursorFilter, pageResult } = await import('../../core/http/list-query');
  const profiles = await DriverProfile.find({ ...cursorFilter(page?.cursor) }).sort({ createdAt: -1, _id: -1 }).limit(page?.paginated ? page.limit + 1 : 100);
  const employees = await Employee.find({ _id: { $in: profiles.map(profile => profile.employeeId) } });
  const byId = new Map(employees.map(employee => [String(employee._id), employee]));
  const agreements = includePay ? await CompensationAgreement.find({ employeeId: { $in: employees.map(employee => employee._id) } }) : [];
  const source = page?.paginated ? pageResult(profiles, page.limit).items : profiles;
  const mapped = source.map(profile => {
    const employee = byId.get(String(profile.employeeId));
    return {
      id: String(profile._id),
      employeeId: String(profile.employeeId),
      name: employee?.name ?? 'Unknown',
      code: employee?.code,
      phone: employee?.phone ?? null,
      email: employee?.email ?? null,
      userId: employee?.userId ? String(employee.userId) : null,
      employmentStatus: employee?.employmentStatus,
      joiningDate: employee?.joiningDate ? employee.joiningDate.toISOString().slice(0, 10) : null,
      leavingDate: employee?.leavingDate ? employee.leavingDate.toISOString().slice(0, 10) : null,
      photoAttachmentId: employee?.photoAttachmentId ? String(employee.photoAttachmentId) : null,
      licenceNumber: profile.licenceNumber,
      licenceExpiry: profile.licenceExpiry,
      capabilityTags: profile.capabilityTags,
      areaLabel: profile.areaLabel,
      dispatchable: profile.dispatchable,
      liveServiceCount: profile.liveServiceCount,
      maxLiveServices: profile.maxLiveServices,
      ...(includePay
        ? {
            compensation: agreements
              .filter(item => String(item.employeeId) === String(profile.employeeId))
              .map(item => ({ type: item.type, basisPoints: item.basisPoints, fixedMinor: item.fixedMinor, salaryMinor: item.salaryMinor }))
          }
        : {})
    };
  });
  if (!page?.paginated) return mapped;
  const paged = pageResult(profiles, page.limit);
  return { items: mapped, nextCursor: paged.nextCursor, hasMore: paged.hasMore };
}

export async function getDriver(id: string, includePay: boolean): Promise<unknown> {
  const profile = await DriverProfile.findById(id);
  if (!profile) throw AppError.notFound();
  const employee = await Employee.findById(profile.employeeId);
  const agreements = includePay ? await CompensationAgreement.find({ employeeId: profile.employeeId }) : [];
  return {
    id: String(profile._id),
    employeeId: String(profile.employeeId),
    name: employee?.name ?? 'Unknown',
    code: employee?.code,
    phone: employee?.phone ?? null,
    email: employee?.email ?? null,
    userId: employee?.userId ? String(employee.userId) : null,
    employmentStatus: employee?.employmentStatus,
    joiningDate: employee?.joiningDate ? employee.joiningDate.toISOString().slice(0, 10) : null,
    leavingDate: employee?.leavingDate ? employee.leavingDate.toISOString().slice(0, 10) : null,
    photoAttachmentId: employee?.photoAttachmentId ? String(employee.photoAttachmentId) : null,
    licenceNumber: profile.licenceNumber,
    licenceExpiry: profile.licenceExpiry,
    capabilityTags: profile.capabilityTags,
    areaLabel: profile.areaLabel,
    dispatchable: profile.dispatchable,
    liveServiceCount: profile.liveServiceCount,
    maxLiveServices: profile.maxLiveServices,
    ...(includePay
      ? {
          compensation: agreements.map(item => ({ type: item.type, basisPoints: item.basisPoints, fixedMinor: item.fixedMinor, salaryMinor: item.salaryMinor }))
        }
      : {})
  };
}

export async function updateDriver(
  id: string,
  input: { name?: string; phone?: string | null; email?: string | null; licenceNumber?: string | null; areaLabel?: string | null; joiningDate?: string | null; leavingDate?: string | null }
): Promise<unknown> {
  const profile = await DriverProfile.findById(id);
  if (!profile) throw AppError.notFound();
  const employee = await Employee.findById(profile.employeeId);
  if (!employee) throw AppError.notFound();
  const linkedUser = employee.userId ? await User.findById(employee.userId) : null;
  const nextContact = normalizeContact({
    phone: input.phone !== undefined ? input.phone : employee.phone,
    email: input.email !== undefined ? input.email : employee.email
  });
  if (input.email !== undefined && linkedUser) {
    const currentEmail = employee.email ?? linkedUser.email ?? null;
    if ((nextContact.email ?? null) !== (currentEmail ? currentEmail.toLowerCase() : null)) {
      throw new AppError('VALIDATION', 'Login email changes require the verified email-change flow');
    }
  }
  await assertDriverContactAvailable(nextContact, {
    employeeId: String(employee._id),
    userId: linkedUser ? String(linkedUser._id) : employee.userId ? String(employee.userId) : null
  });
  if (input.name !== undefined) employee.name = input.name.trim();
  if (input.phone !== undefined) {
    employee.phone = nextContact.phone;
    employee.phoneNormalized = nextContact.phoneNormalized;
  }
  if (input.email !== undefined) employee.email = nextContact.email;
  if (input.joiningDate !== undefined) employee.joiningDate = input.joiningDate ? new Date(`${input.joiningDate}T00:00:00.000Z`) : null;
  if (input.leavingDate !== undefined) employee.leavingDate = input.leavingDate ? new Date(`${input.leavingDate}T00:00:00.000Z`) : null;
  if (employee.joiningDate && employee.leavingDate && employee.leavingDate < employee.joiningDate) throw new AppError('VALIDATION', 'Leaving date cannot be before joining date');
  if (input.licenceNumber !== undefined) profile.licenceNumber = input.licenceNumber?.trim() ? input.licenceNumber.trim() : null;
  if (input.areaLabel !== undefined) profile.areaLabel = input.areaLabel?.trim() ? input.areaLabel.trim() : null;
  try {
    await withTransaction(async session => {
      await employee.save({ session });
      await profile.save({ session });
      if (linkedUser && (input.phone !== undefined || input.name !== undefined)) {
        if (input.phone !== undefined) {
          linkedUser.phone = nextContact.phone;
          linkedUser.phoneNormalized = nextContact.phoneNormalized;
        }
        if (input.name !== undefined) linkedUser.name = input.name.trim();
        await linkedUser.save({ session });
      }
    });
  } catch (err) {
    if (isDuplicateKeyError(err)) throw new AppError('DUPLICATE', input.phone !== undefined ? DUPLICATE_PHONE_MESSAGE : DUPLICATE_EMAIL_MESSAGE);
    throw err;
  }
  return getDriver(id, false);
}

export async function setDispatchable(id: string, dispatchable: boolean): Promise<unknown> {
  const profile = await DriverProfile.findByIdAndUpdate(id, { $set: { dispatchable } }, { new: true });
  if (!profile) throw AppError.notFound();
  return { id, dispatchable };
}

export async function setDriverCapacity(id: string, maxLiveServices: number): Promise<unknown> {
  if (!Number.isInteger(maxLiveServices) || maxLiveServices < 1) throw new AppError('VALIDATION', 'Live service limit must be at least 1');
  const profile = await DriverProfile.findByIdAndUpdate(id, { $set: { maxLiveServices } }, { new: true });
  if (!profile) throw AppError.notFound();
  return { id, maxLiveServices: profile.maxLiveServices };
}

export async function linkDriverUser(driverId: string, userId: string): Promise<unknown> {
  const profile = await DriverProfile.findById(driverId);
  if (!profile) throw AppError.notFound();
  const employee = await Employee.findById(profile.employeeId);
  const user = await User.findById(userId);
  if (!employee || !user) throw AppError.notFound();
  if (user.employeeId && String(user.employeeId) !== String(employee._id)) throw new AppError('CONFLICT', 'That login is already linked to another employee');
  if (employee.userId && String(employee.userId) !== String(user._id)) throw new AppError('CONFLICT', 'That driver is already linked to another login');
  const other = await User.findOne({ employeeId: employee._id, _id: { $ne: user._id } });
  if (other) throw new AppError('CONFLICT', 'That employee is already linked to another login');
  await withTransaction(async session => {
    await User.updateOne({ _id: user._id }, { $set: { employeeId: employee._id } }, { session });
    await Employee.updateOne({ _id: employee._id }, { $set: { userId: user._id } }, { session });
  });
  return { driverId, userId, employeeId: String(employee._id) };
}

export async function unlinkDriverUser(driverId: string): Promise<unknown> {
  const profile = await DriverProfile.findById(driverId);
  if (!profile) throw AppError.notFound();
  const employee = await Employee.findById(profile.employeeId);
  if (!employee) throw AppError.notFound();
  await withTransaction(async session => {
    if (employee.userId) await User.updateOne({ _id: employee.userId }, { $set: { employeeId: null } }, { session });
    await Employee.updateOne({ _id: employee._id }, { $set: { userId: null } }, { session });
  });
  return { driverId, unlinked: true };
}

export async function addCompensation(input: { employeeId: string; type: string; basisPoints?: number; fixedMinor?: number; salaryMinor?: number; effectiveFrom: string }): Promise<unknown> {
  return withTransaction(async session => {
    const created = await CompensationAgreement.create(
      [{ employeeId: input.employeeId, type: input.type, basisPoints: input.basisPoints ?? 0, fixedMinor: input.fixedMinor ?? 0, salaryMinor: input.salaryMinor ?? 0, effectiveFrom: new Date(input.effectiveFrom) }] as any,
      { session, ordered: true }
    );
    const row = created[0] as { _id: Types.ObjectId };
    await writeAudit(session, { action: 'compensation.create', entityType: 'compensation_agreement', entityId: String(row._id) });
    return { id: String(row._id) };
  });
}

export async function addDocument(input: { ownerType: string; ownerId: string; documentType: string; number?: string; expiryDate?: string; attachmentId?: string }): Promise<unknown> {
  const created = await RecordedDocument.create({
    ownerType: input.ownerType,
    ownerId: input.ownerId,
    documentType: input.documentType,
    number: input.number ?? null,
    expiryDate: input.expiryDate ? new Date(input.expiryDate) : null,
    attachmentId: input.attachmentId ?? null
  });
  return { id: String(created._id) };
}

function publicCustomer(row: { _id: Types.ObjectId; name: string; phones: { raw: string; normalized: string }[]; email?: string | null; address?: string | null; isCreditCustomer: boolean; creditLimitMinor?: number | null; notes?: string | null }) {
  return {
    id: String(row._id),
    name: row.name,
    phones: row.phones,
    email: row.email ?? null,
    address: row.address ?? null,
    isCreditCustomer: row.isCreditCustomer,
    creditLimitMinor: row.creditLimitMinor ?? null,
    notes: row.notes ?? null
  };
}

export async function createCustomer(input: { name: string; phone?: string; email?: string; address?: string; notes?: string; isCreditCustomer?: boolean; creditLimitMinor?: number }): Promise<unknown> {
  const normalized = input.phone ? normalizePhone(input.phone) : null;
  const warning = normalized ? await Customer.findOne({ 'phones.normalized': normalized }) : null;
  const created = await Customer.create({
    name: input.name.trim(),
    phones: normalized && input.phone ? [{ raw: input.phone, normalized }] : [],
    email: input.email?.toLowerCase() ?? null,
    address: input.address ?? null,
    notes: input.notes ?? null,
    isCreditCustomer: input.isCreditCustomer ?? false,
    creditLimitMinor: input.creditLimitMinor ?? null
  });
  return { id: String(created._id), name: created.name, phoneWarning: warning ? 'Another customer already uses this phone' : null };
}

export async function listCustomers(q?: string, page?: { paginated: boolean; limit: number; cursor?: string }): Promise<unknown[] | { items: unknown[]; nextCursor: string | null; hasMore: boolean }> {
  const { cursorFilter, pageResult, combineFilters } = await import('../../core/http/list-query');
  const search = q
    ? (() => {
        const pattern = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        return { $or: [{ name: pattern }, { email: pattern }, { 'phones.raw': pattern }, { 'phones.normalized': pattern }, { address: pattern }] };
      })()
    : undefined;
  const filter = combineFilters(cursorFilter(page?.cursor), search);
  const rows = await Customer.find(filter).sort({ createdAt: -1, _id: -1 }).limit(page?.paginated ? page.limit + 1 : 100);
  if (!page?.paginated) return rows.map(publicCustomer);
  const paged = pageResult(rows, page.limit);
  return { items: paged.items.map(publicCustomer), nextCursor: paged.nextCursor, hasMore: paged.hasMore };
}

export async function getCustomer(id: string): Promise<unknown> {
  const customer = await Customer.findById(id);
  if (!customer) throw AppError.notFound();
  const vehicles = await CustomerVehicle.find({ customerId: customer._id }).sort({ plate: 1 });
  return {
    ...publicCustomer(customer),
    vehicles: vehicles.map(vehicle => ({
      id: String(vehicle._id),
      plate: vehicle.plate,
      make: vehicle.make ?? null,
      model: vehicle.model ?? null,
      year: vehicle.year ?? null,
      colour: vehicle.colour ?? null
    }))
  };
}

export async function updateCustomer(id: string, input: { name?: string; phone?: string; email?: string | null; address?: string | null; notes?: string | null; isCreditCustomer?: boolean; creditLimitMinor?: number | null }): Promise<unknown> {
  const customer = await Customer.findById(id);
  if (!customer) throw AppError.notFound();
  if (input.name !== undefined) customer.name = input.name.trim();
  if (input.email !== undefined) customer.email = input.email ? input.email.toLowerCase() : null;
  if (input.address !== undefined) customer.address = input.address;
  if (input.notes !== undefined) customer.notes = input.notes;
  if (input.isCreditCustomer !== undefined) customer.isCreditCustomer = input.isCreditCustomer;
  if (input.creditLimitMinor !== undefined) customer.creditLimitMinor = input.creditLimitMinor;
  let phoneWarning: string | null = null;
  if (input.phone !== undefined) {
    const raw = input.phone.trim();
    if (!raw) {
      customer.phones = [];
    } else {
      const normalized = normalizePhone(raw);
      const other = await Customer.findOne({ _id: { $ne: customer._id }, 'phones.normalized': normalized });
      phoneWarning = other ? 'Another customer already uses this phone' : null;
      customer.phones = [{ raw, normalized }];
    }
  }
  await customer.save();
  return { ...publicCustomer(customer), phoneWarning };
}

export async function addCustomerVehicle(customerId: string, input: { plate: string; make?: string; model?: string; year?: number; colour?: string; tyreSize?: string }): Promise<unknown> {
  if (!(await Customer.findById(customerId))) throw AppError.notFound();
  try {
    const created = await CustomerVehicle.create({ customerId, plate: input.plate.trim().toUpperCase(), make: input.make ?? null, model: input.model ?? null, year: input.year ?? null, colour: input.colour ?? null, tyreSize: input.tyreSize ?? null });
    return { id: String(created._id), plate: created.plate };
  } catch (err) {
    if (isDuplicateKeyError(err)) throw new AppError('DUPLICATE', 'This registration is already on file');
    throw err;
  }
}

export async function createCategory(name: string): Promise<{ id: string; name: string }> {
  try {
    const created = await ServiceCategory.create({ name: name.trim(), sort: 0, active: true });
    return { id: String(created._id), name: created.name };
  } catch (err) {
    if (isDuplicateKeyError(err)) throw new AppError('DUPLICATE', 'A category with this name already exists');
    throw err;
  }
}

export async function publishType(input: {
  categoryId: string;
  name: string;
  code: string;
  pricing: { method: PricingMethod; defaultChargeMinor: number; perKmMinor?: number };
  fields?: { key: string; label: string; type: string; required?: boolean; options?: string[] }[];
  requirements?: { pickup?: boolean; destination?: boolean; vehicle?: boolean; photos?: boolean; equipmentTags?: string[] };
  reviewRequired?: boolean;
  description?: string;
}): Promise<unknown> {
  if ((input.fields?.length ?? 0) > MAX_CUSTOM_FIELDS) throw new AppError('VALIDATION', `A service type can have at most ${MAX_CUSTOM_FIELDS} extra fields`);
  return withTransaction(async session => {
    let type = await ServiceType.findOne({ code: input.code }).session(session);
    if (!type) {
      const created = await ServiceType.create([{ categoryId: input.categoryId, name: input.name, code: input.code, active: true }] as any, { session, ordered: true });
      type = created[0] as NonNullable<typeof type>;
    }
    const latest = await ServiceTypeVersion.find({ serviceTypeId: type._id }).sort({ version: -1 }).limit(1).session(session);
    const version = (latest[0]?.version ?? 0) + 1;
    const published = await ServiceTypeVersion.create(
      [
        {
          serviceTypeId: type._id,
          version,
          description: input.description ?? null,
          pricing: { method: input.pricing.method, defaultChargeMinor: input.pricing.defaultChargeMinor, perKmMinor: input.pricing.perKmMinor ?? 0 },
          expectedDurationMinutes: 60,
          fields: (input.fields ?? []).map(field => ({ key: field.key, label: field.label, type: field.type, required: field.required ?? false, options: field.options ?? [] })),
          requirements: {
            pickup: input.requirements?.pickup ?? false,
            destination: input.requirements?.destination ?? false,
            vehicle: input.requirements?.vehicle ?? false,
            photos: input.requirements?.photos ?? false,
            equipmentTags: input.requirements?.equipmentTags ?? []
          },
          reviewRequired: input.reviewRequired ?? true,
          publishedAt: new Date()
        }
      ] as any,
      { session, ordered: true }
    );
    const doc = published[0] as { _id: Types.ObjectId };
    await ServiceType.updateOne({ _id: type._id }, { $set: { currentVersionId: doc._id, name: input.name } }, { session });
    await writeAudit(session, { action: 'catalogue.publish', entityType: 'service_type_version', entityId: String(doc._id), after: { code: input.code, version } });
    return { id: String(type._id), versionId: String(doc._id), version };
  });
}

export async function listCatalogue(): Promise<unknown> {
  const categories = await ServiceCategory.find({}).sort({ name: 1 });
  const types = await ServiceType.find({}).sort({ name: 1 });
  const versions = await ServiceTypeVersion.find({ _id: { $in: types.map(type => type.currentVersionId).filter(Boolean) } });
  const byId = new Map(versions.map(version => [String(version._id), version]));
  return {
    categories: categories.map(category => ({ id: String(category._id), name: category.name })),
    types: types.map(type => ({
      id: String(type._id),
      categoryId: String(type.categoryId),
      name: type.name,
      code: type.code,
      currentVersion: type.currentVersionId ? byId.get(String(type.currentVersionId)) ?? null : null
    }))
  };
}

export async function seedDefaultCatalogue(): Promise<unknown> {
  if ((await ServiceCategory.countDocuments()) > 0) return listCatalogue();
  const specs = [
    ['Tyres', 'Flat tyre repair', 'flat-tyre', 'flat', 8000, 0, false, false],
    ['Tyres', 'Tyre replacement', 'tyre-replacement', 'flat', 15000, 0, false, false],
    ['Battery', 'Battery replacement', 'battery-replacement', 'flat', 25000, 0, false, false],
    ['Battery', 'Battery jump-start', 'jump-start', 'flat', 7000, 0, false, false],
    ['Recovery', 'Vehicle recovery', 'vehicle-recovery', 'callout_plus_distance', 15000, 500, true, true],
    ['Roadside', 'Roadside assistance', 'roadside', 'flat', 10000, 0, true, false]
  ] as const;
  const ids = new Map<string, string>();
  for (const [category, name, code, method, charge, perKm, pickup, destination] of specs) {
    let categoryId = ids.get(category);
    if (!categoryId) {
      categoryId = (await createCategory(category)).id;
      ids.set(category, categoryId);
    }
    await publishType({
      categoryId,
      name,
      code,
      pricing: { method, defaultChargeMinor: charge, perKmMinor: perKm },
      requirements: { pickup, destination, vehicle: true },
      reviewRequired: true
    });
  }
  return listCatalogue();
}

export async function createFleetVehicle(input: { name: string; registration: string; make?: string; model?: string; capabilityTags?: string[] }): Promise<unknown> {
  try {
    const created = await FleetVehicle.create({ name: input.name, registration: input.registration.trim().toUpperCase(), make: input.make ?? null, model: input.model ?? null, capabilityTags: input.capabilityTags ?? [], status: 'operational', version: 0 });
    return { id: String(created._id), registration: created.registration, status: created.status };
  } catch (err) {
    if (isDuplicateKeyError(err)) throw new AppError('DUPLICATE', 'That registration is already in the fleet');
    throw err;
  }
}

export async function listFleetVehicles(): Promise<unknown[]> {
  const rows = await FleetVehicle.find({}).sort({ registration: 1 }).limit(100);
  return rows.map(publicFleetVehicle);
}

function publicFleetVehicle(row: { _id: Types.ObjectId; name: string; registration: string; make?: string | null; model?: string | null; status: string; capabilityTags?: string[]; assignedDriverId?: Types.ObjectId | null; photoAttachmentId?: Types.ObjectId | null }) {
  return {
    id: String(row._id),
    name: row.name,
    registration: row.registration,
    make: row.make ?? null,
    model: row.model ?? null,
    status: row.status,
    capabilityTags: row.capabilityTags ?? [],
    assignedDriverId: row.assignedDriverId ? String(row.assignedDriverId) : null,
    photoAttachmentId: row.photoAttachmentId ? String(row.photoAttachmentId) : null
  };
}

export async function getFleetVehicle(id: string): Promise<unknown> {
  const row = await FleetVehicle.findById(id);
  if (!row) throw AppError.notFound();
  return publicFleetVehicle(row);
}

export async function updateFleetVehicle(id: string, input: { name?: string; registration?: string; make?: string | null; model?: string | null; assignedDriverId?: string | null }): Promise<unknown> {
  try {
    return await withTransaction(async session => {
      const row = await FleetVehicle.findById(id).session(session);
      if (!row) throw AppError.notFound();
      const previousDriverId = row.assignedDriverId ? String(row.assignedDriverId) : null;
      if (input.name !== undefined) row.name = input.name.trim();
      if (input.make !== undefined) row.set('make', input.make?.trim() ? input.make.trim() : null);
      if (input.model !== undefined) row.set('model', input.model?.trim() ? input.model.trim() : null);
      if (input.registration !== undefined) row.registration = input.registration.trim().toUpperCase();
      if (input.assignedDriverId !== undefined) {
        if (input.assignedDriverId && !(await DriverProfile.findById(input.assignedDriverId).session(session))) throw AppError.notFound('Driver not found');
        row.assignedDriverId = input.assignedDriverId ? new Types.ObjectId(input.assignedDriverId) : null;
      }
      await row.save({ session });
      const nextDriverId = row.assignedDriverId ? String(row.assignedDriverId) : null;
      if (input.assignedDriverId !== undefined && previousDriverId !== nextDriverId) {
        const changedAt = new Date().toISOString();
        const actorId = requireTenantContext().actor.id;
        if (previousDriverId) {
          await notifyDriver(session, previousDriverId, {
            type: 'vehicle.assigned',
            dedupKey: `vehicle:${id}:${previousDriverId}:${changedAt}:removed`,
            actorId,
            title: 'Vehicle assignment changed',
            body: `${row.registration} is no longer assigned to you.`,
            destination: { kind: 'driver_home' }
          });
        }
        if (nextDriverId) {
          await notifyDriver(session, nextDriverId, {
            type: 'vehicle.assigned',
            dedupKey: `vehicle:${id}:${nextDriverId}:${changedAt}:assigned`,
            actorId,
            title: 'Vehicle assigned',
            body: `${row.registration} is now assigned to you.`,
            destination: { kind: 'driver_home' }
          });
        }
      }
      return publicFleetVehicle(row);
    });
  } catch (err) {
    if (isDuplicateKeyError(err)) throw new AppError('DUPLICATE', 'That registration is already in the fleet');
    throw err;
  }
}

export async function createShift(input: { name: string; startMinutes: number; endMinutes: number; graceMinutes?: number }): Promise<unknown> {
  const { createShift: create } = await import('./shifts');
  return create(input);
}

export async function scheduleShift(input: { employeeId: string; date: string; shiftId: string }): Promise<unknown> {
  const shift = await Shift.findById(input.shiftId);
  if (!shift) throw AppError.notFound();
  const created = await ScheduleEntry.create({
    employeeId: input.employeeId,
    date: input.date,
    shiftId: shift._id,
    shiftSnapshot: { name: shift.name, startMinutes: shift.startMinutes, endMinutes: shift.endMinutes, graceMinutes: shift.graceMinutes }
  });
  return { id: String(created._id) };
}

export async function companyPolicies() {
  const company = await Company.findById(companyId());
  return readPolicies(company?.policies);
}

export function quotePreview(method: PricingMethod, defaultChargeMinor: number, perKmMinor: number, distanceKm?: number, discountMinor?: number, taxRateBps = 0) {
  return priceService({ method, defaultChargeMinor, perKmMinor, distanceKm, discountMinor, taxRateBps });
}
