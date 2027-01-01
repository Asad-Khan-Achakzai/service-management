export type PushData = {
  v?: number;
  kind?: string;
  action?: string;
  nonce?: string;
  notificationId?: string;
  destination?: unknown;
  assignmentId?: string;
  seq?: number;
  reference?: string;
  category?: string;
  expiresAt?: number;
  serverNow?: number;
  outcome?: string;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** Expo puts the custom payload in `data`. Older deliveries may still nest it under `body`. */
export function readPushData(value: unknown): PushData {
  const source = asRecord(value);
  if (!source) return {};
  const nested = typeof source.body === 'string' ? safeJson(source.body) : asRecord(source.body);
  const data = nested ?? source;
  return {
    v: typeof data.v === 'number' ? data.v : undefined,
    kind: typeof data.kind === 'string' ? data.kind : undefined,
    action: typeof data.action === 'string' ? data.action : undefined,
    nonce: typeof data.nonce === 'string' ? data.nonce : undefined,
    notificationId: typeof data.notificationId === 'string' ? data.notificationId : undefined,
    destination: data.destination,
    assignmentId: typeof data.assignmentId === 'string' ? data.assignmentId : undefined,
    seq: typeof data.seq === 'number' ? data.seq : undefined,
    reference: typeof data.reference === 'string' ? data.reference : undefined,
    category: typeof data.category === 'string' ? data.category : undefined,
    expiresAt: typeof data.expiresAt === 'number' ? data.expiresAt : undefined,
    serverNow: typeof data.serverNow === 'number' ? data.serverNow : undefined,
    outcome: typeof data.outcome === 'string' ? data.outcome : undefined
  };
}

function safeJson(value: string): Record<string, unknown> | null {
  try {
    return asRecord(JSON.parse(value));
  } catch {
    return null;
  }
}

export function isOfferRing(data: PushData): boolean {
  return (data.kind === 'offer' || data.kind === 'offer_test') && data.action === 'ring' && Boolean(data.assignmentId);
}

export function isOfferStop(data: PushData): boolean {
  return data.kind === 'offer' && data.action === 'stop' && Boolean(data.assignmentId);
}
