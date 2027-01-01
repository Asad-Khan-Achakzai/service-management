import { randomBytes, timingSafeEqual } from 'node:crypto';
import { Types, type ClientSession, type HydratedDocument } from 'mongoose';
import { CompanyStatus, UserStatus, type PushCapabilities } from '@vsp/shared';
import { z } from 'zod';
import { config } from '../../config/env';
import { withTransaction } from '../../core/db/transaction';
import { AppError, isDuplicateKeyError } from '../../core/errors';
import { hashSecret } from '../access/crypto';
import { Company, RefreshToken, User } from '../access/models';
import type { Principal } from '../access/principal';
import { PushDelivery, PushDevice, WAITING, type PushDeviceDoc } from './push.models';
import { challengeMessage, offerMessage } from './push-payload';
import { isExpoPushToken, pushTransport } from './push-provider';

const CHALLENGE_TTL_MS = 10 * 60_000;
const CHALLENGE_RESEND_MS = 60_000;
const TEST_TTL_MS = 5 * 60_000;
const REVOKED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export type PushDeviceRow = HydratedDocument<PushDeviceDoc>;

export const capabilitiesSchema = z
  .object({
    notifications: z.enum(['granted', 'denied', 'undetermined']),
    incomingChannel: z.enum(['ok', 'silent', 'blocked', 'unknown']).optional(),
    fullScreen: z.enum(['granted', 'denied', 'not_applicable']).optional(),
    timeSensitive: z.enum(['enabled', 'disabled', 'not_applicable', 'unknown']).optional()
  })
  .strict();

export const registerBody = z
  .object({
    expoPushToken: z.string().refine(isExpoPushToken, 'Not an Expo push token'),
    platform: z.enum(['ios', 'android']),
    deviceName: z.string().max(80).optional(),
    appVersion: z.string().max(40).optional(),
    capabilities: capabilitiesSchema
  })
  .strict();

const live = () => ({ revokedAt: null, replacedById: null, expiresAt: { $gt: new Date() } });

interface PhoneSession {
  familyId: string;
  deviceId: string;
  issuedAt: Date;
}

/** Resolve the phone login behind an access token. Browser sessions have no refresh token. */
async function phoneSession(principal: Principal, session: ClientSession | null = null): Promise<PhoneSession | null> {
  const token = await RefreshToken.findOne({ accessSessionId: principal.sessionId, userId: principal.userId, ...live() }).session(session);
  if (!token) return null;
  const first = await RefreshToken.findOne({ familyId: token.familyId }).sort({ createdAt: 1 }).select('createdAt').session(session);
  return { familyId: token.familyId, deviceId: token.deviceId, issuedAt: first?.createdAt ?? token.createdAt ?? new Date() };
}

async function requirePhone(principal: Principal, session: ClientSession | null = null): Promise<PhoneSession> {
  if (principal.realm !== 'company' || !principal.companyId) throw AppError.forbidden('Phone notifications belong to a company account');
  const phone = await phoneSession(principal, session);
  if (!phone) throw AppError.forbidden('Phone notifications need a sign-in from the mobile app');
  return phone;
}

const nonce = () => randomBytes(24).toString('base64url');

function matches(hash: string | null, value: string): boolean {
  if (!hash) return false;
  const given = Buffer.from(hashSecret(value));
  const stored = Buffer.from(hash);
  return given.length === stored.length && timingSafeEqual(given, stored);
}

export function deviceView(row: PushDeviceDoc & { _id: unknown }) {
  return {
    id: String(row._id),
    platform: row.platform,
    deviceName: row.deviceName,
    appVersion: row.appVersion,
    status: row.status,
    verifying: Boolean(row.pendingToken),
    capabilities: row.capabilities,
    testConfirmedAt: row.testConfirmedAt,
    lastSeenAt: row.lastSeenAt
  };
}

/** The registered phone that is making this request, if any. */
export async function currentDevice(principal: Principal): Promise<PushDeviceRow | null> {
  const phone = await phoneSession(principal);
  return phone ? PushDevice.findOne({ tokenFamilyId: phone.familyId, userId: principal.userId, status: { $in: ['pending', 'active'] } }) : null;
}

/**
 * Register or refresh this phone. An unknown token must answer a challenge push first, so
 * typing somebody else's token or device id never attaches it to this account.
 */
export async function registerDevice(principal: Principal, input: z.infer<typeof registerBody>): Promise<unknown> {
  const phone = await requirePhone(principal);
  if (!config.pushEnabled) return { status: 'push_disabled' };
  const now = new Date();
  const details = {
    platform: input.platform,
    deviceName: input.deviceName ?? null,
    appVersion: input.appVersion ?? null,
    capabilities: input.capabilities as PushCapabilities,
    lastSeenAt: now
  };
  const save = () =>
    PushDevice.findOneAndUpdate(
      { tokenFamilyId: phone.familyId },
      {
        $set: details,
        $setOnInsert: { companyId: principal.companyId, userId: principal.userId, deviceId: phone.deviceId, sessionIssuedAt: phone.issuedAt, status: 'pending' }
      },
      { upsert: true, new: true }
    );
  let row = await save().catch(err => {
    // Two first registrations from the same phone. The row exists now.
    if (!isDuplicateKeyError(err)) throw err;
    return save();
  });
  if (row.status === 'active' && row.expoPushToken === input.expoPushToken) {
    if (row.pendingToken) row = (await PushDevice.findByIdAndUpdate(row._id, { $set: { pendingToken: null, challengeHash: null } }, { new: true }))!;
    return deviceView(row);
  }
  const recentlySent = row.pendingToken === input.expoPushToken && row.challengeSentAt && now.getTime() - row.challengeSentAt.getTime() < CHALLENGE_RESEND_MS;
  if (recentlySent) return deviceView(row);

  const secret = nonce();
  const updated = await PushDevice.findOneAndUpdate(
    { _id: row._id, challengeSentAt: row.challengeSentAt },
    {
      $set: {
        // A revoked or invalid row belongs to a login that is live again only through this request.
        status: row.status === 'active' ? 'active' : 'pending',
        pendingToken: input.expoPushToken,
        challengeHash: hashSecret(secret),
        challengeSentAt: now,
        challengeExpiresAt: new Date(now.getTime() + CHALLENGE_TTL_MS),
        revokedAt: null,
        revokeReason: null,
        deleteAt: null
      }
    },
    { new: true }
  );
  if (!updated) return deviceView((await PushDevice.findById(row._id))!);
  const [result] = await pushTransport().send([challengeMessage(input.expoPushToken, secret)]);
  if (result && result.kind !== 'accepted') {
    // Allow an immediate retry instead of making the driver wait for a message that never left.
    await PushDevice.updateOne({ _id: row._id, challengeSentAt: now }, { $set: { challengeSentAt: null } });
    return { ...deviceView(updated), challengeError: result.code };
  }
  return deviceView(updated);
}

export async function confirmDevice(principal: Principal, value: string): Promise<unknown> {
  const run = () =>
    withTransaction(async session => {
      const phone = await requirePhone(principal, session);
      const row = await PushDevice.findOne({ tokenFamilyId: phone.familyId, userId: principal.userId }).session(session);
      if (!row || !row.pendingToken || !row.challengeExpiresAt || row.challengeExpiresAt <= new Date() || !matches(row.challengeHash, value)) {
        throw new AppError('BUSINESS_RULE', 'This verification is no longer valid. Try again.');
      }
      const owner = await PushDevice.findOne({ expoPushToken: row.pendingToken, status: 'active', _id: { $ne: row._id } }).session(session);
      if (owner) {
        if (owner.sessionIssuedAt > row.sessionIssuedAt) throw new AppError('CONFLICT', 'A newer sign-in is using this phone');
        await revoke({ _id: owner._id }, 'replaced', session);
      }
      const now = new Date();
      const updated = await PushDevice.findOneAndUpdate(
        { _id: row._id, challengeHash: row.challengeHash },
        { $set: { status: 'active', expoPushToken: row.pendingToken, pendingToken: null, challengeHash: null, challengeExpiresAt: null, verifiedAt: now, lastSeenAt: now, lastReceiptAt: now } },
        { new: true, session }
      );
      if (!updated) throw new AppError('CONFLICT', 'The phone was changed by another request');
      return deviceView(updated);
    });
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run();
    } catch (err) {
      // Two accounts confirmed the same token together. The rerun sees the winner and compares ages.
      if (!isDuplicateKeyError(err) || attempt >= 3) throw err;
    }
  }
}

export async function updateCapabilities(principal: Principal, capabilities: PushCapabilities): Promise<unknown> {
  const device = await currentDevice(principal);
  if (!device) throw AppError.notFound('This phone is not registered');
  const row = await PushDevice.findByIdAndUpdate(device._id, { $set: { capabilities, lastSeenAt: new Date() } }, { new: true });
  return deviceView(row!);
}

/** Send the driver a real urgent alert so they can confirm that it is seen and heard. */
export async function sendTestAlert(principal: Principal): Promise<unknown> {
  const device = await currentDevice(principal);
  if (!device || device.status !== 'active' || !device.expoPushToken) throw new AppError('BUSINESS_RULE', 'Register this phone before testing alerts');
  const secret = nonce();
  const now = new Date();
  await PushDevice.updateOne({ _id: device._id }, { $set: { testHash: hashSecret(secret), testExpiresAt: new Date(now.getTime() + TEST_TTL_MS) } });
  const [result] = await pushTransport().send([
    offerMessage(
      {
        token: device.expoPushToken,
        platform: device.platform,
        assignmentId: `test-${String(device._id)}`,
        seq: Math.floor(now.getTime() / 1000),
        reference: 'Test alert',
        category: 'No service is assigned',
        expiresAt: new Date(now.getTime() + 60_000),
        test: { nonce: secret }
      },
      now
    )
  ]);
  if (result?.kind === 'invalid_device') await invalidateDevice(device._id, result.code);
  if (result?.kind !== 'accepted') throw new AppError('BUSINESS_RULE', 'The test alert could not be sent. Try again in a minute.', { details: { code: result?.code } });
  return { sent: true };
}

export async function confirmTestAlert(principal: Principal, value: string): Promise<unknown> {
  const device = await currentDevice(principal);
  if (!device || !device.testExpiresAt || device.testExpiresAt <= new Date() || !matches(device.testHash, value)) {
    throw new AppError('BUSINESS_RULE', 'This test has expired. Send another one.');
  }
  const now = new Date();
  const row = await PushDevice.findByIdAndUpdate(device._id, { $set: { testHash: null, testExpiresAt: null, testConfirmedAt: now, lastSeenAt: now, lastReceiptAt: now } }, { new: true });
  return deviceView(row!);
}

/** End matching registrations and stop everything still waiting to be sent to them. */
async function revoke(filter: Record<string, unknown>, reason: string, session: ClientSession | null, status: 'revoked' | 'invalid' = 'revoked'): Promise<number> {
  const rows = await PushDevice.find({ ...filter, status: { $in: ['pending', 'active'] } }).select('_id').session(session);
  if (!rows.length) return 0;
  const now = new Date();
  const deleteAt = new Date(now.getTime() + REVOKED_RETENTION_MS);
  const ids = rows.map(row => row._id);
  await PushDevice.updateMany(
    { _id: { $in: ids } },
    { $set: { status, expoPushToken: null, pendingToken: null, challengeHash: null, testHash: null, revokedAt: now, revokeReason: reason, deleteAt } },
    { session: session ?? undefined }
  );
  await PushDelivery.updateMany(
    { pushDeviceId: { $in: ids }, status: { $in: WAITING } },
    { $set: { status: 'skipped', reason: `device_${reason}`, nextAttemptAt: null, deleteAt } },
    { session: session ?? undefined }
  );
  return ids.length;
}

export async function invalidateDevice(id: unknown, code: string): Promise<void> {
  await revoke({ _id: id }, code, null, 'invalid');
}

export async function unregisterDevice(principal: Principal): Promise<void> {
  const phone = await phoneSession(principal);
  if (phone) await revoke({ tokenFamilyId: phone.familyId, userId: principal.userId }, 'signed_out', null);
}

/** Revoke every phone of this user whose login has ended. Called after any token revocation. */
export async function revokeOrphanDevices(userId: string | Types.ObjectId, session?: ClientSession): Promise<void> {
  const devices = await PushDevice.find({ userId: String(userId), status: { $in: ['pending', 'active'] } }).select('tokenFamilyId').session(session ?? null);
  if (!devices.length) return;
  const alive = await RefreshToken.distinct('familyId', { familyId: { $in: devices.map(row => row.tokenFamilyId) }, ...live() }).session(session ?? null);
  const ended = devices.filter(row => !alive.includes(row.tokenFamilyId)).map(row => row._id);
  if (ended.length) await revoke({ _id: { $in: ended } }, 'session_ended', session ?? null);
}

/**
 * Phones that may be sent to right now. The login is checked again on every send, so an
 * expired login or a missed revocation can never leak a message.
 */
export async function sendableDevices(companyId: Types.ObjectId, userIds: string[], session: ClientSession | null = null): Promise<PushDeviceRow[]> {
  if (!userIds.length) return [];
  const devices = await PushDevice.find({ companyId, userId: { $in: userIds }, status: 'active' }).session(session);
  if (!devices.length || !(await Company.exists({ _id: companyId, status: CompanyStatus.Active }).session(session))) return [];
  const users = await User.find({ _id: { $in: userIds }, companyId, status: UserStatus.Active }).select('_id').session(session);
  const activeUsers = new Set(users.map(user => String(user._id)));
  const alive = new Set<string>(await RefreshToken.distinct('familyId', { familyId: { $in: devices.map(row => row.tokenFamilyId) }, ...live() }).session(session));
  return devices.filter(row => row.expoPushToken && activeUsers.has(row.userId) && alive.has(row.tokenFamilyId));
}
