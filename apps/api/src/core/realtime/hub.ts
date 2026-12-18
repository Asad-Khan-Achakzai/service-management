import type { Response } from 'express';

export interface StreamClient {
  id: string;
  companyId: string;
  userId?: string;
  permissions: Set<string>;
  res: Response;
}

export interface RealtimeEvent {
  id: string;
  companyId: string;
  type: string;
  payload?: unknown;
  /** Audience filter: a permission key and/or explicit user ids. Empty = all company users. */
  audience?: { permission?: string; userIds?: string[] };
}

/**
 * In-process Server-Sent-Events hub (plan section 16). Each API instance keeps its own
 * connected clients and pushes events the relay hands it. Delivery to a browser is best
 * effort; correctness comes from REST refetch and reconnect replay.
 */
class RealtimeHub {
  private clients = new Map<string, StreamClient>();

  register(client: StreamClient): () => void {
    this.clients.set(client.id, client);
    return () => this.clients.delete(client.id);
  }

  size(): number {
    return this.clients.size;
  }

  publish(event: RealtimeEvent): void {
    for (const client of this.clients.values()) {
      if (client.companyId !== event.companyId) continue;
      if (!this.isAudience(client, event)) continue;
      this.write(client, event);
    }
  }

  private isAudience(client: StreamClient, event: RealtimeEvent): boolean {
    const audience = event.audience;
    if (!audience) return true;
    if (audience.userIds && audience.userIds.length > 0) {
      if (!client.userId || !audience.userIds.includes(client.userId)) return false;
    }
    if (audience.permission && !client.permissions.has(audience.permission)) return false;
    return true;
  }

  private write(client: StreamClient, event: RealtimeEvent): void {
    try {
      client.res.write(`id: ${event.id}\n`);
      client.res.write(`event: ${event.type}\n`);
      client.res.write(`data: ${JSON.stringify(event.payload ?? {})}\n\n`);
    } catch {
      this.clients.delete(client.id);
    }
  }
}

export const hub = new RealtimeHub();
