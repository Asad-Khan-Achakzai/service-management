import { Types } from 'mongoose';
import { CompanyStatus, JobStatus, PLATFORM_PERMISSION_KEYS, UserStatus, isPlatformPermission } from '@vsp/shared';
import { AppError, isDuplicateKeyError } from '../../core/errors';
import { withTransaction } from '../../core/db/transaction';
import { runWithTenant } from '../../core/db/tenant-context';
import { writeAudit } from '../../core/audit/audit';
import { Job } from '../../core/queue/work-queue.model';
import { assertPasswordPolicy, hashPassword } from './crypto';
import { Company, Role, Session, SupportAccess, User, type CompanyDoc, type ManagerCreation } from './models';
import { hub } from '../../core/realtime/hub';
import { notifyOwners } from './notifications';
import { normalizeEmail, slugify } from './phone';
import { ROLE_TEMPLATES } from './role-templates';
import { assertEmailAvailable, assertIdentityWritesOpen, claimActiveEmail, identityEmail } from './email-identity';
import { publicUser } from './auth.service';
import { readPolicies } from '../ops/policies';
import { isIanaTimezone } from '../ops/timezone';
import type { PublicUser } from './principal';

export interface CreateCompanyInput {
  legalName: string;
  tradingName: string;
  slug?: string;
  email?: string;
  phone?: string;
  address?: string;
  currency?: string;
  timezone?: string;
  owner: { name: string; email: string; password: string; phone?: string };
}

export async function createCompany(input: CreateCompanyInput, actor: { id: string; label: string }): Promise<unknown> {
  const slug = slugify(input.slug || input.tradingName);
  if (!slug) throw new AppError('VALIDATION', 'A company slug is required');
  if (input.timezone) assertTimezone(input.timezone);
  assertIdentityWritesOpen();
  const ownerEmail = identityEmail(input.owner.email);
  if (!ownerEmail) throw new AppError('VALIDATION', 'A company admin email is required');
  await assertEmailAvailable(ownerEmail.emailNormalized);
  assertPasswordPolicy(input.owner.password, ownerEmail.email);
  const passwordHash = await hashPassword(input.owner.password);
  const companyId = new Types.ObjectId();

  try {
    return await runWithTenant(
      { companyId, actor: { type: 'platform', id: actor.id, label: actor.label } },
      () =>
        withTransaction(async session => {
          await Company.create(
            [
              {
                _id: companyId,
                legalName: input.legalName.trim(),
                tradingName: input.tradingName.trim(),
                slug,
                email: input.email ? normalizeEmail(input.email) : null,
                phone: input.phone ?? null,
                address: input.address ?? null,
                currency: input.currency ?? 'AED',
                timezone: input.timezone ?? 'Asia/Dubai',
                status: CompanyStatus.Active,
                settings: { managerCreation: 'not_allowed', locale: 'en' },
                modules: {},
                sessionGeneration: 0
              }
            ] as any,
            { session, ordered: true }
          );

          const createdRoles = await Role.create(
            ROLE_TEMPLATES.map(template => ({
              name: template.name,
              permissionKeys: [...template.keys],
              rank: template.rank,
              assignableRoleIds: [] as Types.ObjectId[],
              isOwnerRole: template.isOwnerRole,
              isSystemTemplate: true
            })) as any,
            { session, ordered: true }
          );
          const roles = createdRoles as Array<{ _id: Types.ObjectId; name: string; isOwnerRole: boolean }>;
          const ownerRole = roles.find(role => role.isOwnerRole);
          const manager = roles.find(role => role.name === 'Manager');
          const driver = roles.find(role => role.name === 'Driver');
          if (!ownerRole || !manager || !driver) throw new AppError('INTERNAL', 'Role templates were not created');

          await Role.updateOne(
            { _id: ownerRole._id },
            { $set: { assignableRoleIds: [manager._id, driver._id] } },
            { session }
          );
          await Role.updateOne(
            { _id: manager._id },
            { $set: { assignableRoleIds: [driver._id] } },
            { session }
          );

          const owners = await User.create(
            [
              {
                realm: 'company',
                companyId,
                name: input.owner.name.trim(),
                email: ownerEmail.email,
                emailNormalized: ownerEmail.emailNormalized,
                phone: input.owner.phone ?? null,
                passwordHash,
                roleId: ownerRole._id,
                permissionKeys: [],
                status: UserStatus.Active
              }
            ] as any,
            { session, ordered: true }
          );
          const owner = owners[0] as { _id: Types.ObjectId };
          await claimActiveEmail(owner._id, ownerEmail.emailNormalized, session);
          await writeAudit(session, {
            action: 'company.create',
            entityType: 'company',
            entityId: String(companyId),
            after: { slug, ownerId: String(owner._id) }
          });
          return {
            id: String(companyId),
            slug,
            status: CompanyStatus.Active,
            owner: { id: String(owner._id), email: ownerEmail.email }
          };
        })
    );
  } catch (err) {
    if (isDuplicateKeyError(err) || (err instanceof AppError && err.code === 'DUPLICATE')) {
      throw new AppError('DUPLICATE', 'That company slug or company admin email is already in use');
    }
    throw err;
  }
}

export async function listCompanies(): Promise<unknown[]> {
  const rows = await Company.find({}).sort({ createdAt: -1 }).limit(200);
  return rows.map(companyJson);
}

export async function getCompany(id: string): Promise<unknown> {
  const company = await Company.findById(id);
  if (!company) throw AppError.notFound();
  return companyJson(company);
}

export async function updateCompany(id: string, patch: Partial<Pick<CompanyDoc, 'legalName' | 'tradingName' | 'email' | 'phone' | 'address' | 'currency' | 'timezone'>>, actorLabel: string): Promise<unknown> {
  const company = await Company.findById(id);
  if (!company) throw AppError.notFound();
  if (patch.legalName) company.legalName = patch.legalName;
  if (patch.tradingName) company.tradingName = patch.tradingName;
  if (patch.email !== undefined) company.email = patch.email ? normalizeEmail(patch.email) : null;
  if (patch.phone !== undefined) company.phone = patch.phone;
  if (patch.address !== undefined) company.address = patch.address;
  if (patch.currency) company.currency = patch.currency;
  if (patch.timezone) {
    assertTimezone(patch.timezone);
    company.timezone = patch.timezone;
  }
  await withTransaction(async session => {
    await company.save({ session });
    await writeAudit(session, {
      action: 'company.update',
      entityType: 'company',
      entityId: String(company._id),
      after: { ...patch, actor: actorLabel }
    });
  });
  return companyJson(company);
}

export async function setCompanyStatus(id: string, status: string): Promise<unknown> {
  if (!Object.values(CompanyStatus).includes(status as CompanyStatus)) {
    throw new AppError('VALIDATION', 'Unknown company status');
  }
  const company = await Company.findById(id);
  if (!company) throw AppError.notFound();
  const previous = company.status;
  company.status = status;
  if (status === CompanyStatus.Suspended || status === CompanyStatus.Deactivated) {
    company.sessionGeneration += 1;
  }
  await withTransaction(async session => {
    await company.save({ session });
    await writeAudit(session, {
      action: 'company.status',
      entityType: 'company',
      entityId: String(company._id),
      before: { status: previous },
      after: { status, sessionGeneration: company.sessionGeneration }
    });
  });
  if (status === CompanyStatus.Suspended || status === CompanyStatus.Deactivated) hub.closeCompany(String(company._id));
  return companyJson(company);
}

export async function updateSettings(patch: { managerCreation?: ManagerCreation; locale?: string; timezone?: string; currency?: string; tradingName?: string; phone?: string; address?: string }): Promise<unknown> {
  const { requireTenantContext } = await import('../../core/db/tenant-context');
  const company = await Company.findById(requireTenantContext().companyId);
  if (!company) throw AppError.notFound();
  if (patch.managerCreation) company.settings.managerCreation = patch.managerCreation;
  if (patch.locale) company.settings.locale = patch.locale;
  if (patch.timezone) {
    assertTimezone(patch.timezone);
    company.timezone = patch.timezone;
  }
  if (patch.currency) company.currency = patch.currency;
  if (patch.tradingName) company.tradingName = patch.tradingName;
  if (patch.phone !== undefined) company.phone = patch.phone;
  if (patch.address !== undefined) company.address = patch.address;
  company.markModified('settings');
  await withTransaction(async session => {
    await company.save({ session });
    await writeAudit(session, { action: 'company.settings', entityType: 'company', entityId: String(company._id), after: patch });
  });
  return companyJson(company);
}

export async function updateModules(modules: Record<string, boolean>): Promise<unknown> {
  const { requireTenantContext } = await import('../../core/db/tenant-context');
  const company = await Company.findById(requireTenantContext().companyId);
  if (!company) throw AppError.notFound();
  company.modules = modules;
  company.markModified('modules');
  await withTransaction(async session => {
    await company.save({ session });
    await writeAudit(session, { action: 'company.modules', entityType: 'company', entityId: String(company._id), after: modules });
  });
  return companyJson(company);
}

export async function requestSupport(companyId: string, requesterId: string, reason: string): Promise<unknown> {
  const company = await Company.findById(companyId);
  if (!company) throw AppError.notFound();
  const doc = await SupportAccess.create({
    companyId: company._id,
    requesterId,
    reason: reason.trim(),
    status: 'pending'
  });
  await runWithTenant(
    { companyId: company._id, actor: { type: 'platform', id: requesterId, label: 'platform-support' } },
    () =>
      withTransaction(async session => {
        await writeAudit(session, {
          action: 'support.request',
          entityType: 'support_access',
          entityId: String(doc._id),
          after: { reason: reason.trim() }
        });
        await notifyOwners(session, company._id, {
          type: 'support.requested',
          title: 'Platform support access requested',
          body: reason.trim(),
          dedupKey: `support:${String(doc._id)}:requested`,
          destination: { kind: 'admin_support' }
        });
      })
  );
  const [view] = await enrichSupport([doc]);
  return view;
}

export async function listSupport(companyFilter?: string): Promise<unknown[]> {
  const filter = companyFilter ? { companyId: companyFilter } : {};
  const rows = await SupportAccess.find(filter).sort({ createdAt: -1 }).limit(100);
  return enrichSupport(rows);
}

export async function getSupportForRequester(id: string, requesterId: string) {
  const access = await SupportAccess.findById(id);
  if (!access || String(access.requesterId) !== requesterId) throw AppError.notFound();
  return access;
}

export function isSupportGrantActive(access: { status: string; expiresAt?: Date | null }): boolean {
  return access.status === 'approved' && !!access.expiresAt && access.expiresAt.getTime() > Date.now();
}

export async function enterSupport(id: string, requesterId: string): Promise<unknown> {
  const access = await getSupportForRequester(id, requesterId);
  if (!isSupportGrantActive(access)) throw new AppError('FORBIDDEN', 'Support access is not active');
  const [view] = await enrichSupport([access]);
  return view;
}

export async function revokeSupport(id: string, actorUserId: string, companyId?: string): Promise<unknown> {
  const access = companyId
    ? await SupportAccess.findOne({ _id: id, companyId })
    : await SupportAccess.findOne({ _id: id, requesterId: actorUserId });
  if (!access) throw AppError.notFound();
  if (access.status !== 'approved') {
    throw new AppError('BUSINESS_RULE', 'Only an approved support grant can be revoked');
  }
  access.status = 'revoked';
  access.expiresAt = new Date();
  access.decidedAt = new Date();
  await runWithTenant(
    { companyId: access.companyId, actor: { type: companyId ? 'user' : 'platform', id: actorUserId, label: 'support-revoke' } },
    () =>
      withTransaction(async session => {
        await access.save({ session });
        await writeAudit(session, {
          action: 'support.revoke',
          entityType: 'support_access',
          entityId: String(access._id),
          after: { status: 'revoked' }
        });
      })
  );
  const [view] = await enrichSupport([access]);
  return view;
}

export async function decideSupport(id: string, actorUserId: string, decision: 'approved' | 'declined'): Promise<unknown> {
  const { requireTenantContext } = await import('../../core/db/tenant-context');
  const access = await SupportAccess.findOne({ _id: id, companyId: requireTenantContext().companyId });
  if (!access) throw AppError.notFound();
  if (access.status !== 'pending') {
    throw new AppError('ALREADY_DECIDED', 'This support request was already decided', { details: { status: access.status } });
  }
  access.status = decision;
  access.approvedBy = new Types.ObjectId(actorUserId);
  access.decidedAt = new Date();
  access.expiresAt = decision === 'approved' ? new Date(Date.now() + 2 * 60 * 60 * 1000) : null;
  await withTransaction(async session => {
    await access.save({ session });
    await writeAudit(session, {
      action: 'support.decide',
      entityType: 'support_access',
      entityId: String(access._id),
      after: { decision, expiresAt: access.expiresAt }
    });
  });
  const [view] = await enrichSupport([access]);
  return view;
}

export async function listPlatformUsers(): Promise<PublicUser[]> {
  const rows = await User.find({ realm: 'platform' }).sort({ createdAt: -1 });
  return rows.map(row => publicUser(row));
}

export async function createPlatformUser(input: { name: string; email: string; password: string; permissionKeys?: string[] }): Promise<PublicUser> {
  const keys = input.permissionKeys ?? [...PLATFORM_PERMISSION_KEYS];
  for (const key of keys) {
    if (!isPlatformPermission(key)) throw new AppError('VALIDATION', `Not a platform permission: ${key}`);
  }
  assertIdentityWritesOpen();
  const identity = identityEmail(input.email);
  if (!identity) throw new AppError('VALIDATION', 'A valid email address is required');
  await assertEmailAvailable(identity.emailNormalized);
  assertPasswordPolicy(input.password, identity.email);
  const passwordHash = await hashPassword(input.password);
  try {
    return await withTransaction(async session => {
      const created = await User.create(
        [
          {
            realm: 'platform',
            companyId: null,
            name: input.name.trim(),
            email: identity.email,
            emailNormalized: identity.emailNormalized,
            passwordHash,
            permissionKeys: keys,
            status: UserStatus.Active,
            roleId: null
          }
        ] as any,
        { session, ordered: true }
      );
      const user = created[0] as { _id: Types.ObjectId } & Parameters<typeof publicUser>[0];
      await claimActiveEmail(user._id, identity.emailNormalized, session);
      return publicUser(user);
    });
  } catch (err) {
    if (isDuplicateKeyError(err) || (err instanceof AppError && err.code === 'DUPLICATE')) {
      throw new AppError('DUPLICATE', 'A user with this email already exists');
    }
    throw err;
  }
}

export async function updatePlatformUser(id: string, patch: { name?: string; status?: string; permissionKeys?: string[] }): Promise<PublicUser> {
  const user = await User.findOne({ _id: id, realm: 'platform' });
  if (!user) throw AppError.notFound();
  if (patch.permissionKeys) {
    for (const key of patch.permissionKeys) {
      if (!isPlatformPermission(key)) throw new AppError('VALIDATION', `Not a platform permission: ${key}`);
    }
    user.permissionKeys = patch.permissionKeys;
  }
  if (patch.name) user.name = patch.name.trim();
  if (patch.status) {
    user.status = patch.status;
    if (patch.status !== UserStatus.Active) {
      await Session.updateMany({ userId: user._id, revokedAt: null }, { $set: { revokedAt: new Date() } });
      const { revokeRefreshTokens } = await import('./session-revoke');
      await revokeRefreshTokens({ userId: user._id });
    }
  }
  await user.save();
  return publicUser(user);
}

export async function listJobs(status?: string): Promise<unknown[]> {
  const filter = status ? { status } : {};
  const rows = await Job.find(filter).sort({ createdAt: -1 }).limit(100);
  const companyIds = [...new Set(rows.map(job => (job.companyId ? String(job.companyId) : '')).filter(Boolean))];
  const companies = companyIds.length ? await Company.find({ _id: { $in: companyIds } }).select('tradingName slug') : [];
  const companyById = new Map(companies.map(company => [String(company._id), company]));
  return rows.map(job => {
    const company = job.companyId ? companyById.get(String(job.companyId)) : undefined;
    return {
      id: String(job._id),
      type: job.type,
      status: job.status,
      attempts: job.attempts,
      maxAttempts: job.maxAttempts,
      lastError: job.lastError,
      runAt: job.runAt,
      createdAt: job.createdAt,
      lastAttemptedAt: job.lastAttemptedAt ?? job.finishedAt ?? null,
      finishedAt: job.finishedAt,
      result: job.type === 'ledger.integrity' ? job.result ?? null : null,
      companyId: job.companyId ? String(job.companyId) : null,
      companyName: company?.tradingName ?? null,
      companySlug: company?.slug ?? null
    };
  });
}

export async function requeueJob(id: string): Promise<unknown> {
  const job = await Job.findById(id);
  if (!job) throw AppError.notFound();
  if (job.status !== JobStatus.Dead && job.status !== JobStatus.Failed) {
    throw new AppError('BUSINESS_RULE', 'Only failed or dead jobs can be requeued');
  }
  job.status = JobStatus.Queued;
  job.runAt = new Date();
  job.attempts = 0;
  job.lockedBy = null;
  job.lockedUntil = null;
  job.lastError = null;
  job.finishedAt = null;
  await job.save();
  return { id: String(job._id), status: job.status };
}

export async function ensurePlatformSeed(email?: string, password?: string): Promise<void> {
  if (!email || !password) return;
  const existing = await User.findOne({
    $or: [{ emailNormalized: normalizeEmail(email) }, { email: normalizeEmail(email) }]
  });
  if (existing) return;
  await createPlatformUser({ name: 'Platform Admin', email, password, permissionKeys: [...PLATFORM_PERMISSION_KEYS] });
}

function assertTimezone(value: string): void {
  if (!isIanaTimezone(value)) throw new AppError('VALIDATION', 'Choose a valid timezone.');
}

function companyJson(company: CompanyDoc & { _id?: unknown }) {
  return {
    id: String(company._id),
    legalName: company.legalName,
    tradingName: company.tradingName,
    slug: company.slug,
    email: company.email ?? null,
    phone: company.phone ?? null,
    address: company.address ?? null,
    currency: company.currency,
    timezone: company.timezone,
    status: company.status,
    settings: company.settings,
    policies: readPolicies(company.policies),
    modules: company.modules ?? {},
    sessionGeneration: company.sessionGeneration,
    logoAttachmentId: company.logoAttachmentId ? String(company.logoAttachmentId) : null
  };
}

function displayStatus(doc: { status: string; expiresAt?: Date | null }): string {
  if (doc.status === 'approved' && doc.expiresAt && doc.expiresAt.getTime() <= Date.now()) return 'expired';
  return doc.status;
}

async function enrichSupport(
  rows: Array<{
    _id?: unknown;
    companyId: Types.ObjectId;
    requesterId: Types.ObjectId;
    approvedBy?: Types.ObjectId | null;
    reason: string;
    status: string;
    expiresAt?: Date | null;
    decidedAt?: Date | null;
    createdAt?: Date;
  }>
): Promise<unknown[]> {
  const companyIds = [...new Set(rows.map(row => String(row.companyId)))];
  const userIds = [
    ...new Set(
      rows.flatMap(row => [String(row.requesterId), row.approvedBy ? String(row.approvedBy) : '']).filter(Boolean)
    )
  ];
  const [companies, users] = await Promise.all([
    companyIds.length ? Company.find({ _id: { $in: companyIds } }).select('tradingName slug') : Promise.resolve([]),
    userIds.length ? User.find({ _id: { $in: userIds } }).select('name email') : Promise.resolve([])
  ]);
  const companyById = new Map(companies.map(company => [String(company._id), company]));
  const userById = new Map(users.map(user => [String(user._id), user]));
  return rows.map(row => {
    const company = companyById.get(String(row.companyId));
    const requester = userById.get(String(row.requesterId));
    const approver = row.approvedBy ? userById.get(String(row.approvedBy)) : undefined;
    const status = displayStatus(row);
    return {
      id: String(row._id),
      companyId: String(row.companyId),
      companyName: company?.tradingName ?? null,
      companySlug: company?.slug ?? null,
      requesterId: String(row.requesterId),
      requesterName: requester?.name ?? null,
      requesterEmail: requester?.email ?? null,
      approvedByName: approver?.name ?? null,
      reason: row.reason,
      status,
      grantActive: status === 'approved',
      expiresAt: row.expiresAt ?? null,
      decidedAt: row.decidedAt ?? null,
      createdAt: row.createdAt ?? null
    };
  });
}
