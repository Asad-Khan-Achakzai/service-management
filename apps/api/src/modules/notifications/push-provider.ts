import { config } from '../../config/env';
import { logger } from '../../core/logger';

const SEND_URL = 'https://exp.host/--/api/v2/push/send';
const RECEIPT_URL = 'https://exp.host/--/api/v2/push/getReceipts';
const TIMEOUT_MS = 15_000;
export const SEND_BATCH = 100;
export const RECEIPT_BATCH = 300;

export interface PushMessage {
  to: string;
  title?: string;
  subtitle?: string;
  body?: string;
  data?: Record<string, unknown>;
  sound?: string | null;
  priority?: 'default' | 'normal' | 'high';
  ttl?: number;
  badge?: number;
  channelId?: string;
  categoryId?: string;
  collapseId?: string;
  tag?: string;
  interruptionLevel?: 'active' | 'critical' | 'passive' | 'time-sensitive';
}

/**
 * `accepted`: Expo took it. `invalid_device`: the phone uninstalled or changed its token.
 * `retry`: temporary; `uncertain` when Expo may have taken it although no reply arrived.
 * `permanent`: repeating the same message cannot succeed.
 */
export type SendResult =
  | { kind: 'accepted'; ticketId: string }
  | { kind: 'invalid_device'; code: string }
  | { kind: 'retry'; code: string; uncertain?: boolean; retryAfterMs?: number }
  | { kind: 'permanent'; code: string };

export type ReceiptResult = { kind: 'ok' } | Exclude<SendResult, { kind: 'accepted' }>;

export interface PushTransport {
  /** Results are in the same order as the messages. Never throws. */
  send: (messages: PushMessage[]) => Promise<SendResult[]>;
  /** Missing ids have no receipt yet. Never throws. */
  receipts: (ticketIds: string[]) => Promise<Map<string, ReceiptResult>>;
}

export function isExpoPushToken(value: string): boolean {
  return /^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,100}\]$/.test(value);
}

interface ExpoItem {
  status?: string;
  id?: string;
  message?: string;
  details?: { error?: string };
}

function classify(item: ExpoItem | undefined): Exclude<SendResult, { kind: 'accepted' }> {
  const code = item?.details?.error ?? 'UnknownError';
  switch (code) {
    case 'DeviceNotRegistered':
      return { kind: 'invalid_device', code };
    case 'MessageTooBig':
    case 'MismatchSenderId':
    case 'DeveloperError':
      return { kind: 'permanent', code };
    default:
      // Rate limits and provider outages pass. Broken credentials can be repaired before the deadline.
      return { kind: 'retry', code };
  }
}

async function post(url: string, body: unknown): Promise<{ status: number; retryAfterMs?: number; json: { data?: unknown; errors?: Array<{ code?: string }> } }> {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      ...(config.expoAccessToken ? { authorization: `Bearer ${config.expoAccessToken}` } : {})
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  const seconds = Number(res.headers.get('retry-after'));
  const json = (await res.json().catch(() => ({}))) as { data?: unknown; errors?: Array<{ code?: string }> };
  return { status: res.status, retryAfterMs: Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 3600) * 1000 : undefined, json };
}

export const expoTransport: PushTransport = {
  async send(messages) {
    let reply: Awaited<ReturnType<typeof post>>;
    try {
      reply = await post(SEND_URL, messages);
    } catch (err) {
      logger.warn({ reason: err instanceof Error ? err.name : 'unknown', count: messages.length }, 'expo push request failed');
      return messages.map(() => ({ kind: 'retry', code: 'NetworkError', uncertain: true }));
    }
    const { status, json, retryAfterMs } = reply;
    if (status === 200 && Array.isArray(json.data) && json.data.length === messages.length) {
      return (json.data as ExpoItem[]).map(item => (item.status === 'ok' && item.id ? { kind: 'accepted', ticketId: item.id } : classify(item)));
    }
    const code = json.errors?.[0]?.code ?? `Http${status}`;
    logger.warn({ status, code, count: messages.length }, 'expo push request refused');
    // One malformed message fails the whole request, so find it by sending each on its own.
    if (status === 400 && messages.length > 1) {
      const single: SendResult[] = [];
      for (const message of messages) single.push(...(await expoTransport.send([message])));
      return single;
    }
    if (status === 400 || status === 413) return messages.map(() => ({ kind: 'permanent', code }));
    return messages.map(() => ({ kind: 'retry', code, uncertain: status === 200 || status >= 500, retryAfterMs }));
  },
  async receipts(ticketIds) {
    const found = new Map<string, ReceiptResult>();
    try {
      const { status, json } = await post(RECEIPT_URL, { ids: ticketIds });
      if (status !== 200 || !json.data || typeof json.data !== 'object') return found;
      for (const [id, item] of Object.entries(json.data as Record<string, ExpoItem>)) {
        found.set(id, item.status === 'ok' ? { kind: 'ok' } : classify(item));
      }
    } catch (err) {
      logger.warn({ reason: err instanceof Error ? err.name : 'unknown' }, 'expo receipt request failed');
    }
    return found;
  }
};

let transport: PushTransport = expoTransport;

export const pushTransport = (): PushTransport => transport;

/** Automated tests replace the network. Nothing in the application calls this. */
export function setPushTransport(next: PushTransport | null): void {
  transport = next ?? expoTransport;
}
