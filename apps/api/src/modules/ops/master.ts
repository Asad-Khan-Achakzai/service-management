import { Types } from 'mongoose';
import { MAX_CUSTOM_FIELDS, priceService, type PricingMethod } from '@vsp/shared';
import { AppError, isDuplicateKeyError } from '../../core/errors';
import { requireTenantContext } from '../../core/db/tenant-context';
import { withTransaction } from '../../core/db/transaction';
import { writeAudit } from '../../core/audit/audit';
import { formatReference, nextSeq } from '../../core/counters/counters';
import { Role, User } from '../access/models';
import { createAccount } from '../access/directory';
import type { CeilingActor } from '../access/grant-ceiling';
import { normalizePhone } from '../access/phone';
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

export async function createEmployee(input: { name: string; phone?: string; email?: string; designation?: string; department?: string }): Promise<{ id: string; code: string; name: string }> {
  const code = formatReference('EMP', await nextSeq(companyId(), 'employee'));
  return withTransaction(async session => {
    const created = await Employee.create(
      [
        {
          code,
          name: input.name.trim(),
          phone: input.phone ?? null,
          phoneNormalized: input.phone ? normalizePhone(input.phone) : null,
          email: input.email?.toLowerCase() ?? null,
          designation: input.designation ?? null,
          department: input.department ?? null,
          employmentStatus: 'active'
        }
      ] as any,
      { session, ordered: true }
    );
    const employee = created[0] as { _id: Types.ObjectId };
    await writeAudit(session, { action: 'employee.create', entityType: 'employee', entityId: String(employee._id), after: { code } });
    return { id: String(employee._id), code, name: input.name.trim() };
  });
}

export async function listEmployees(q?: string): Promise<unknown[]> {
  const filter: Record<string, unknown> = {};
  if (q) filter.name = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const rows = await Employee.find(filter).sort({ createdAt: -1 }).limit(100);
  return rows.map(row => ({
    id: String(row._id),
    code: row.code,
    name: row.name,
    phone: row.phone,
    email: row.email,
    designation: row.designation,
    employmentStatus: row.employmentStatus,
    userId: row.userId ? String(row.userId) : null
  }));
}

export async function createDriver(
  actor: CeilingActor,
  input: { name: string; phone?: string; email?: string; password?: string; licenceNumber?: string; licenceExpiry?: string; capabilityTags?: string[]; areaLabel?: string }
): Promise<unknown> {
  const employee = await createEmployee({ name: input.name, phone: input.phone, email: input.email, designation: 'Driver' });
  const created = await withTransaction(async session => {
    const profiles = await DriverProfile.create(
      [
        {
          employeeId: employee.id,
          licenceNumber: input.licenceNumber ?? null,
          licenceExpiry: input.licenceExpiry ? new Date(input.licenceExpiry) : null,
          capabilityTags: input.capabilityTags ?? [],
          areaLabel: input.areaLabel ?? null,
          dispatchable: true,
          maxLiveServices: 1,
          liveServiceCount: 0
        }
      ] as any,
      { session, ordered: true }
    );
    const profile = profiles[0] as { _id: Types.ObjectId };
    await writeAudit(session, { action: 'driver.create', entityType: 'driver_profile', entityId: String(profile._id), after: { employeeId: employee.id } });
    return { id: String(profile._id), employeeId: employee.id, code: employee.code, name: employee.name };
  });
  if (!input.email) return created;
  const role = await Role.findOne({ name: 'Driver', isSystemTemplate: true });
  if (!role) throw new AppError('BUSINESS_RULE', 'The Driver role template is missing');
  const account = await createAccount(actor, { name: input.name, email: input.email, phone: input.phone, roleId: String(role._id), password: input.password });
  if (account.user) {
    await User.updateOne({ _id: account.user.id }, { $set: { employeeId: employee.id } });
    await Employee.updateOne({ _id: employee.id }, { $set: { userId: account.user.id } });
  }
  return { ...created, user: account.user, devToken: account.devToken ?? null };
}

export async function listDrivers(includePay: boolean): Promise<unknown[]> {
  const profiles = await DriverProfile.find({}).limit(100);
  const employees = await Employee.find({ _id: { $in: profiles.map(profile => profile.employeeId) } });
  const byId = new Map(employees.map(employee => [String(employee._id), employee]));
  const agreements = includePay ? await CompensationAgreement.find({ employeeId: { $in: employees.map(employee => employee._id) } }) : [];
  return profiles.map(profile => {
    const employee = byId.get(String(profile.employeeId));
    return {
      id: String(profile._id),
      employeeId: String(profile.employeeId),
      name: employee?.name ?? 'Unknown',
      code: employee?.code,
      phone: employee?.phone ?? null,
      email: employee?.email ?? null,
      employmentStatus: employee?.employmentStatus,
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
    employmentStatus: employee?.employmentStatus,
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
  input: { name?: string; phone?: string | null; email?: string | null; licenceNumber?: string | null; areaLabel?: string | null }
): Promise<unknown> {
  const profile = await DriverProfile.findById(id);
  if (!profile) throw AppError.notFound();
  const employee = await Employee.findById(profile.employeeId);
  if (!employee) throw AppError.notFound();
  if (input.name !== undefined) employee.name = input.name.trim();
  if (input.phone !== undefined) {
    employee.phone = input.phone?.trim() ? input.phone.trim() : null;
    employee.phoneNormalized = employee.phone ? normalizePhone(employee.phone) : null;
  }
  if (input.email !== undefined) employee.email = input.email?.trim() ? input.email.trim().toLowerCase() : null;
  if (input.licenceNumber !== undefined) profile.licenceNumber = input.licenceNumber?.trim() ? input.licenceNumber.trim() : null;
  if (input.areaLabel !== undefined) profile.areaLabel = input.areaLabel?.trim() ? input.areaLabel.trim() : null;
  await employee.save();
  await profile.save();
  return getDriver(id, false);
}

export async function setDispatchable(id: string, dispatchable: boolean): Promise<unknown> {
  const profile = await DriverProfile.findByIdAndUpdate(id, { $set: { dispatchable } }, { new: true });
  if (!profile) throw AppError.notFound();
  await Employee.updateOne({ _id: profile.employeeId }, { $set: { employmentStatus: dispatchable ? 'active' : 'suspended' } });
  return { id, dispatchable };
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

export async function listCustomers(q?: string): Promise<unknown[]> {
  const filter: Record<string, unknown> = {};
  if (q) {
    const pattern = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ name: pattern }, { email: pattern }, { 'phones.raw': pattern }, { 'phones.normalized': pattern }, { address: pattern }];
  }
  const rows = await Customer.find(filter).sort({ createdAt: -1 }).limit(100);
  return rows.map(publicCustomer);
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

function publicFleetVehicle(row: { _id: Types.ObjectId; name: string; registration: string; make?: string | null; model?: string | null; status: string; capabilityTags?: string[]; assignedDriverId?: Types.ObjectId | null }) {
  return {
    id: String(row._id),
    name: row.name,
    registration: row.registration,
    make: row.make ?? null,
    model: row.model ?? null,
    status: row.status,
    capabilityTags: row.capabilityTags ?? [],
    assignedDriverId: row.assignedDriverId ? String(row.assignedDriverId) : null
  };
}

export async function getFleetVehicle(id: string): Promise<unknown> {
  const row = await FleetVehicle.findById(id);
  if (!row) throw AppError.notFound();
  return publicFleetVehicle(row);
}

export async function updateFleetVehicle(id: string, input: { name?: string; registration?: string; make?: string | null; model?: string | null }): Promise<unknown> {
  const row = await FleetVehicle.findById(id);
  if (!row) throw AppError.notFound();
  if (input.name !== undefined) row.name = input.name.trim();
  if (input.make !== undefined) row.set('make', input.make?.trim() ? input.make.trim() : null);
  if (input.model !== undefined) row.set('model', input.model?.trim() ? input.model.trim() : null);
  if (input.registration !== undefined) row.registration = input.registration.trim().toUpperCase();
  try {
    await row.save();
  } catch (err) {
    if (isDuplicateKeyError(err)) throw new AppError('DUPLICATE', 'That registration is already in the fleet');
    throw err;
  }
  return publicFleetVehicle(row);
}

export async function createShift(input: { name: string; startMinutes: number; endMinutes: number; graceMinutes?: number }): Promise<unknown> {
  const created = await Shift.create({ name: input.name, startMinutes: input.startMinutes, endMinutes: input.endMinutes, graceMinutes: input.graceMinutes ?? 10, active: true });
  return { id: String(created._id), name: created.name };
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
