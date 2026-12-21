import { createHash, randomBytes } from 'node:crypto';
import argon2 from 'argon2';
import { config } from '../../config/env';
import { AppError } from '../../core/errors';

/**
 * Passwords the API refuses even when they meet the length rule.
 * This is a local denylist, not a live breach corpus. A production deployment can
 * replace `isBreachedPassword` with a k-anonymity check without changing callers.
 */
const COMMON_PASSWORDS = new Set([
  'password',
  'password1',
  'password12',
  'password123',
  '123456789',
  '1234567890',
  '12345678901',
  'qwertyuiop',
  'qwerty12345',
  'letmein123',
  'admin12345',
  'welcome123',
  'iloveyou1',
  'changeme123',
  'passw0rd12'
]);

const MIN_PASSWORD = 10;

export function assertPasswordPolicy(password: string, identifier?: string): void {
  if (password.length < MIN_PASSWORD || password.length > 200) {
    throw new AppError('VALIDATION', `Password must be between ${MIN_PASSWORD} and 200 characters`);
  }
  if (COMMON_PASSWORDS.has(password.toLowerCase())) {
    throw new AppError('VALIDATION', 'This password is too common');
  }
  if (identifier && password.toLowerCase() === identifier.toLowerCase()) {
    throw new AppError('VALIDATION', 'Password must not match the account identifier');
  }
}

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: config.isProduction ? 19456 : 8192,
    timeCost: config.isProduction ? 3 : 2,
    parallelism: 1
  });
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

let dummyHash: Promise<string> | null = null;

/** Used when the account does not exist so login timing does not reveal that fact. */
export function dummyPasswordHash(): Promise<string> {
  if (!dummyHash) dummyHash = hashPassword('not-a-real-account-password');
  return dummyHash;
}

export function newSecret(): string {
  return randomBytes(32).toString('base64url');
}

export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}
