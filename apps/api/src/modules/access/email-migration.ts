import mongoose from 'mongoose';
import { EmailClaim, Role, User } from './models';
import { isLoginEmail, normalizeEmail } from './phone';
import { RETIRED_TEMPLATE_NAMES } from './role-templates';

export interface IdentityScan {
  userCount: number;
  duplicates: Array<{ emailNormalized: string; userIds: string[] }>;
  invalid: Array<{ id: string; email: unknown; reason: string }>;
  pending: Array<{ id: string; pendingEmail: unknown }>;
  retiredAssignments: Array<{ userId: string; roleId: string; roleName: string }>;
  indexes: { users: unknown[]; roles: unknown[] };
}

function usersCol() {
  const db = mongoose.connection.db;
  if (!db) throw new Error('MongoDB is not connected');
  return db.collection('users');
}

function rolesCol() {
  const db = mongoose.connection.db;
  if (!db) throw new Error('MongoDB is not connected');
  return db.collection('roles');
}

export async function scanIdentity(): Promise<IdentityScan> {
  const users = await usersCol().find({}).toArray();
  const byNormalized = new Map<string, string[]>();
  const invalid: IdentityScan['invalid'] = [];
  const pending: IdentityScan['pending'] = [];

  for (const user of users) {
    const id = String(user._id);
    if (user.pendingEmail != null || user.pendingEmailNormalized != null) {
      pending.push({ id, pendingEmail: user.pendingEmail ?? user.pendingEmailNormalized });
    }
    const raw = user.email;
    if (raw == null) continue;
    if (typeof raw !== 'string') {
      invalid.push({ id, email: raw, reason: 'email is not a string' });
      continue;
    }
    if (raw.trim() === '') {
      invalid.push({ id, email: raw, reason: 'empty or whitespace-only email' });
      continue;
    }
    const emailNormalized = normalizeEmail(raw);
    if (!isLoginEmail(emailNormalized)) {
      invalid.push({ id, email: raw, reason: 'invalid email' });
      continue;
    }
    const ids = byNormalized.get(emailNormalized) ?? [];
    ids.push(id);
    byNormalized.set(emailNormalized, ids);
  }

  const duplicates = [...byNormalized.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([emailNormalized, userIds]) => ({ emailNormalized, userIds }));

  const retiredRoles = await rolesCol()
    .find({ name: { $in: [...RETIRED_TEMPLATE_NAMES] } })
    .toArray();
  const retiredIds = retiredRoles.map(role => role._id);
  const retiredAssignments: IdentityScan['retiredAssignments'] = [];
  if (retiredIds.length > 0) {
    const assigned = await usersCol()
      .find({ roleId: { $in: retiredIds } })
      .toArray();
    const roleName = new Map(retiredRoles.map(role => [String(role._id), String(role.name)]));
    for (const user of assigned) {
      retiredAssignments.push({
        userId: String(user._id),
        roleId: String(user.roleId),
        roleName: roleName.get(String(user.roleId)) ?? 'retired'
      });
    }
  }

  return {
    userCount: users.length,
    duplicates,
    invalid,
    pending,
    retiredAssignments,
    indexes: {
      users: await usersCol().indexes(),
      roles: await rolesCol().indexes()
    }
  };
}

export function scanIsBlocking(scan: IdentityScan): boolean {
  return scan.duplicates.length > 0 || scan.invalid.length > 0 || scan.retiredAssignments.length > 0;
}

export async function applyIdentityMigration(): Promise<IdentityScan> {
  const before = await scanIdentity();
  if (scanIsBlocking(before)) {
    throw new Error('Identity migration aborted: dry-run found collisions, invalid emails, or retired-role assignments');
  }

  const users = await usersCol().find({}).toArray();
  for (const user of users) {
    if (typeof user.email === 'string' && user.email.trim() !== '') {
      const emailNormalized = normalizeEmail(user.email);
      await usersCol().updateOne(
        { _id: user._id },
        { $set: { email: emailNormalized, emailNormalized } }
      );
      await EmailClaim.updateOne(
        { emailNormalized },
        { $setOnInsert: { emailNormalized, userId: user._id, kind: 'active' } },
        { upsert: true }
      );
    } else if (user.email === '' || (typeof user.email === 'string' && user.email.trim() === '')) {
      await usersCol().updateOne({ _id: user._id }, { $set: { email: null, emailNormalized: null } });
    }
  }

  const afterBackfill = await scanIdentity();
  if (scanIsBlocking(afterBackfill)) {
    throw new Error('Identity migration aborted after backfill: collisions or invalid emails remain');
  }

  await User.collection.createIndex(
    { emailNormalized: 1 },
    { unique: true, partialFilterExpression: { emailNormalized: { $type: 'string' } }, name: 'emailNormalized_1' }
  );
  await User.collection.createIndex(
    { pendingEmailNormalized: 1 },
    { unique: true, partialFilterExpression: { pendingEmailNormalized: { $type: 'string' } }, name: 'pendingEmailNormalized_1' }
  );
  await EmailClaim.collection.createIndex({ emailNormalized: 1 }, { unique: true, name: 'emailNormalized_1' });

  const created = await User.collection.indexes();
  const uniqueEmail = created.find(index => index.name === 'emailNormalized_1');
  if (!uniqueEmail?.unique) {
    throw new Error('Unique emailNormalized index is missing after create');
  }

  const probe = `migration-probe-${Date.now()}@example.invalid`;
  await usersCol().insertOne({
    realm: 'platform',
    companyId: null,
    name: 'migration-probe',
    email: probe,
    emailNormalized: probe,
    status: 'deactivated',
    permissionKeys: []
  });
  let rejected = false;
  try {
    await usersCol().insertOne({
      realm: 'platform',
      companyId: null,
      name: 'migration-probe-dup',
      email: probe,
      emailNormalized: probe,
      status: 'deactivated',
      permissionKeys: []
    });
  } catch (err) {
    rejected = (err as { code?: number }).code === 11000;
  }
  await usersCol().deleteMany({ name: { $in: ['migration-probe', 'migration-probe-dup'] }, emailNormalized: probe });
  await EmailClaim.deleteMany({ emailNormalized: probe });
  if (!rejected) {
    throw new Error('Unique emailNormalized index did not reject a duplicate insert');
  }

  const indexes = await User.collection.indexes();
  for (const index of indexes) {
    if (index.name === 'companyId_1_email_1' || index.name === 'email_1') {
      await User.collection.dropIndex(index.name);
    }
  }

  await Role.collection.updateMany({ isOwnerRole: true, name: 'Owner' }, { $set: { name: 'Company Admin' } });
  const retired = await Role.collection.find({ name: { $in: [...RETIRED_TEMPLATE_NAMES] } }).toArray();
  const retiredIds = retired.map(role => role._id);
  if (retiredIds.length > 0) {
    await Role.collection.updateMany({ _id: { $in: retiredIds } }, { $set: { isRetired: true } });
    await Role.collection.updateMany({}, { $pull: { assignableRoleIds: { $in: retiredIds } } as any });
  }

  const companies = await Role.collection.distinct('companyId');
  for (const companyId of companies) {
    const roles = await Role.collection.find({ companyId }).toArray();
    const admin = roles.find(role => role.isOwnerRole);
    const manager = roles.find(role => role.name === 'Manager' && !role.isRetired);
    const driver = roles.find(role => role.name === 'Driver' && !role.isRetired);
    const assignableForAdmin = roles
      .filter(role => !role.isOwnerRole && !role.isRetired && !RETIRED_TEMPLATE_NAMES.includes(role.name as typeof RETIRED_TEMPLATE_NAMES[number]))
      .map(role => role._id);
    if (admin) {
      await Role.collection.updateOne({ _id: admin._id }, { $set: { assignableRoleIds: assignableForAdmin } });
    }
    if (manager && driver) {
      const current = Array.isArray(manager.assignableRoleIds) ? manager.assignableRoleIds : [];
      const kept = current.filter((id: unknown) => !retiredIds.some(retiredId => String(retiredId) === String(id)));
      if (!kept.some((id: unknown) => String(id) === String(driver._id))) kept.push(driver._id);
      await Role.collection.updateOne({ _id: manager._id }, { $set: { assignableRoleIds: kept } });
    }
  }

  return scanIdentity();
}
