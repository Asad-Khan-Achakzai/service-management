import { Types, type ClientSession } from 'mongoose';
import { AppError } from '../../core/errors';
import { requireTenantContext } from '../../core/db/tenant-context';
import { User } from '../access/models';
import { assertEmailAvailable, identityEmail } from '../access/email-identity';
import { normalizeEmail, normalizePhone } from '../access/phone';
import { Employee } from './models';

export const DUPLICATE_PHONE_MESSAGE = 'A driver or user with this phone already exists';
export const DUPLICATE_EMAIL_MESSAGE = 'A driver or user with this email already exists';

export interface IdentityExclude {
  employeeId?: string | null;
  userId?: string | null;
}

export interface NormalizedContact {
  phone: string | null;
  phoneNormalized: string | null;
  email: string | null;
}

function companyId(): Types.ObjectId {
  return requireTenantContext().companyId;
}

function oid(id: string | null | undefined): Types.ObjectId | null {
  return id && Types.ObjectId.isValid(id) ? new Types.ObjectId(id) : null;
}

export function normalizeContact(input: { phone?: string | null; email?: string | null }): NormalizedContact {
  const phone = input.phone?.trim() ? input.phone.trim() : null;
  const email = input.email?.trim() ? normalizeEmail(input.email) : null;
  return {
    phone,
    phoneNormalized: phone ? normalizePhone(phone) : null,
    email
  };
}

export async function assertDriverPhoneAvailable(
  phoneNormalized: string | null,
  exclude: IdentityExclude = {},
  session?: ClientSession
): Promise<void> {
  if (!phoneNormalized) return;
  const employeeFilter: Record<string, unknown> = { phoneNormalized };
  const employeeId = oid(exclude.employeeId);
  if (employeeId) employeeFilter._id = { $ne: employeeId };
  const employeeQuery = Employee.findOne(employeeFilter).select('_id');
  if (session) employeeQuery.session(session);
  if (await employeeQuery) throw new AppError('DUPLICATE', DUPLICATE_PHONE_MESSAGE);

  const userFilter: Record<string, unknown> = {
    realm: 'company',
    companyId: companyId(),
    phoneNormalized
  };
  const userId = oid(exclude.userId);
  if (userId) userFilter._id = { $ne: userId };
  const userQuery = User.findOne(userFilter).select('_id');
  if (session) userQuery.session(session);
  if (await userQuery) throw new AppError('DUPLICATE', DUPLICATE_PHONE_MESSAGE);
}

export async function assertDriverEmailAvailable(
  email: string | null,
  exclude: IdentityExclude = {},
  session?: ClientSession
): Promise<void> {
  if (!email) return;
  const identity = identityEmail(email);
  if (!identity) return;

  const employeeFilter: Record<string, unknown> = { email: identity.email };
  const employeeId = oid(exclude.employeeId);
  if (employeeId) employeeFilter._id = { $ne: employeeId };
  const employeeQuery = Employee.findOne(employeeFilter).select('_id');
  if (session) employeeQuery.session(session);
  if (await employeeQuery) throw new AppError('DUPLICATE', DUPLICATE_EMAIL_MESSAGE);

  try {
    await assertEmailAvailable(identity.emailNormalized, exclude.userId ?? undefined);
  } catch (err) {
    if (err instanceof AppError && err.code === 'DUPLICATE') {
      throw new AppError('DUPLICATE', DUPLICATE_EMAIL_MESSAGE);
    }
    throw err;
  }
}

export async function assertDriverContactAvailable(
  contact: NormalizedContact,
  exclude: IdentityExclude = {},
  session?: ClientSession
): Promise<void> {
  await assertDriverPhoneAvailable(contact.phoneNormalized, exclude, session);
  await assertDriverEmailAvailable(contact.email, exclude, session);
}

export function mapContactDuplicate(err: unknown): never {
  if (err instanceof AppError) throw err;
  throw err;
}
