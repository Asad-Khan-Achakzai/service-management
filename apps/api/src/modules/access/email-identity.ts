import { Types, type ClientSession } from 'mongoose';
import { AppError, isDuplicateKeyError } from '../../core/errors';
import { EmailClaim, User } from './models';
import { isLoginEmail, normalizeEmail } from './phone';

export function assertIdentityWritesOpen(): void {
  if (process.env.IDENTITY_WRITES_PAUSED === '1') {
    throw new AppError('BUSINESS_RULE', 'Identity writes are paused for an email-index migration');
  }
}

/** Stored login email: trimmed lowercase, or null when the account is phone-only. */
export function identityEmail(value: string | null | undefined): { email: string; emailNormalized: string } | null {
  if (value == null) return null;
  const emailNormalized = normalizeEmail(value);
  if (!emailNormalized) {
    throw new AppError('VALIDATION', 'A valid email address is required');
  }
  if (!isLoginEmail(emailNormalized)) {
    throw new AppError('VALIDATION', 'A valid email address is required');
  }
  return { email: emailNormalized, emailNormalized };
}

export async function assertEmailAvailable(emailNormalized: string, exceptUserId?: string): Promise<void> {
  const except = exceptUserId && Types.ObjectId.isValid(exceptUserId) ? new Types.ObjectId(exceptUserId) : null;
  const filter: Record<string, unknown> = {
    $or: [{ emailNormalized }, { pendingEmailNormalized: emailNormalized }, { email: emailNormalized }]
  };
  if (except) filter._id = { $ne: except };
  const existing = await User.findOne(filter).select('_id');
  if (existing) throw new AppError('DUPLICATE', 'A user with this email already exists');
  const claim = await EmailClaim.findOne({ emailNormalized });
  if (claim && (!except || String(claim.userId) !== exceptUserId)) {
    throw new AppError('DUPLICATE', 'A user with this email already exists');
  }
}

export async function claimActiveEmail(
  userId: Types.ObjectId,
  emailNormalized: string,
  session?: ClientSession
): Promise<void> {
  try {
    await EmailClaim.create(
      [{ emailNormalized, userId, kind: 'active' }] as any,
      session ? { session, ordered: true } : { ordered: true }
    );
  } catch (err) {
    if (isDuplicateKeyError(err)) throw new AppError('DUPLICATE', 'A user with this email already exists');
    throw err;
  }
}

export async function claimPendingEmail(
  userId: Types.ObjectId,
  emailNormalized: string,
  session: ClientSession
): Promise<void> {
  await EmailClaim.deleteMany({ userId, kind: 'pending' }, { session });
  try {
    await EmailClaim.create([{ emailNormalized, userId, kind: 'pending' }] as any, { session, ordered: true });
  } catch (err) {
    if (isDuplicateKeyError(err)) throw new AppError('DUPLICATE', 'A user with this email already exists');
    throw err;
  }
}

export async function releasePendingEmail(userId: Types.ObjectId, session: ClientSession): Promise<void> {
  await EmailClaim.deleteMany({ userId, kind: 'pending' }, { session });
}

export async function swapEmailClaims(
  userId: Types.ObjectId,
  previousNormalized: string | null,
  nextNormalized: string,
  session: ClientSession
): Promise<void> {
  if (previousNormalized) {
    await EmailClaim.deleteOne({ emailNormalized: previousNormalized, userId }, { session });
  }
  const updated = await EmailClaim.updateOne(
    { emailNormalized: nextNormalized, userId, kind: 'pending' },
    { $set: { kind: 'active' } },
    { session }
  );
  if (updated.matchedCount !== 1) {
    throw new AppError('CONFLICT', 'The pending email reservation is missing');
  }
}
