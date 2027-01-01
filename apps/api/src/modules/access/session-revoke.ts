import type { ClientSession, Types } from 'mongoose';
import { revokeOrphanDevices } from '../notifications/devices';
import { endStreams } from './access-events';
import { RefreshToken, Session } from './models';

export async function revokeRefreshTokens(
  filter: { userId: string | Types.ObjectId; deviceId?: string; accessSessionId?: string | Types.ObjectId; exceptAccessSessionId?: string | Types.ObjectId },
  session?: ClientSession
): Promise<void> {
  const query: Record<string, unknown> = { userId: filter.userId, revokedAt: null };
  if (filter.deviceId) query.deviceId = filter.deviceId;
  if (filter.accessSessionId) query.accessSessionId = filter.accessSessionId;
  if (filter.exceptAccessSessionId) query.accessSessionId = { $ne: filter.exceptAccessSessionId };
  const update = RefreshToken.updateMany(query, { $set: { revokedAt: new Date() } });
  if (session) update.session(session);
  await update;
  // A stream whose own session is still valid simply reconnects.
  endStreams({ userId: filter.userId }, session);
  await revokeOrphanDevices(filter.userId, session);
}

export async function revokeAllUserAuth(userId: string | Types.ObjectId, session?: ClientSession): Promise<void> {
  const sessions = Session.updateMany({ userId, revokedAt: null }, { $set: { revokedAt: new Date() } });
  if (session) sessions.session(session);
  await sessions;
  await revokeRefreshTokens({ userId }, session);
}

export async function revokeCurrentSessionAuth(userId: string, sessionId: string): Promise<void> {
  await Session.updateOne({ _id: sessionId }, { $set: { revokedAt: new Date() } });
  const tokens = await RefreshToken.find({ userId, accessSessionId: sessionId, revokedAt: null });
  const familyIds = [...new Set(tokens.map(token => token.familyId))];
  if (familyIds.length > 0) {
    await RefreshToken.updateMany({ familyId: { $in: familyIds } }, { $set: { revokedAt: new Date() } });
  }
  endStreams({ sessionIds: [sessionId] });
  await revokeOrphanDevices(userId);
}

export async function revokeDeviceAuth(userId: string, deviceId: string): Promise<void> {
  const tokens = await RefreshToken.find({ userId, deviceId });
  const sessionIds = tokens.map(token => token.accessSessionId).filter(Boolean);
  await RefreshToken.updateMany({ userId, deviceId, revokedAt: null }, { $set: { revokedAt: new Date() } });
  if (sessionIds.length > 0) {
    await Session.updateMany({ _id: { $in: sessionIds }, revokedAt: null }, { $set: { revokedAt: new Date() } });
    endStreams({ sessionIds });
  }
  await revokeOrphanDevices(userId);
}

export async function listUserDevices(userId: string): Promise<Array<{ deviceId: string; lastSeenAt: Date | null; active: boolean }>> {
  const tokens = await RefreshToken.find({ userId }).sort({ createdAt: -1 });
  const byDevice = new Map<string, { deviceId: string; lastSeenAt: Date | null; active: boolean }>();
  for (const token of tokens) {
    const current = byDevice.get(token.deviceId);
    const active = !token.revokedAt && !token.replacedById && token.expiresAt.getTime() > Date.now();
    if (!current) {
      byDevice.set(token.deviceId, { deviceId: token.deviceId, lastSeenAt: token.createdAt ?? null, active });
    } else if (active) {
      current.active = true;
    }
  }
  return [...byDevice.values()];
}
