import type { ClientSession } from 'mongoose';

export interface RelevanceSubject {
  type: string;
  subjectKey?: string | null;
  context?: Record<string, unknown> | null;
}

/** False when the event has been overtaken, for example a request that was already decided. */
export type RelevanceCheck = (subject: RelevanceSubject, session: ClientSession | null) => Promise<boolean>;

const checks = new Map<string, RelevanceCheck>();

/** Domain modules register their own checks, so this module needs no knowledge of their models. */
export function registerRelevance(types: string[], check: RelevanceCheck): void {
  for (const type of types) checks.set(type, check);
}

/** Checked when the notification is created and again just before a push is sent. */
export async function isStillRelevant(subject: RelevanceSubject, session: ClientSession | null = null): Promise<boolean> {
  const check = checks.get(subject.type);
  return check ? check(subject, session) : true;
}
