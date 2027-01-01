import type { Response } from 'express';

export interface StreamClient {
  id: string;
  companyId: string;
  userId?: string;
  sessionId?: string;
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
 * In-process Server-Sent-Events hub (plan section 16).
 *
 * Single-process limit: the outbox relay hands each event to exactly one API process, and
 * only browsers connected to that process hear it. Nothing is lost, because clients refetch
 * on connect and poll while disconnected, but live updates would be delayed for browsers on
 * another instance. Before running more than one instance, every instance must observe
 * committed rows itself (a MongoDB change stream on notifications and outbox events feeding
 * `hub.publish`), and `closeUser`/`closeSession` must be broadcast the same way. The
 * dispatchers and the job queue already use database leases and are safe to run in parallel.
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

  /** End every stream of a user whose access was revoked. The browser's reconnect is then refused. */
  closeUser(userId: string): void {
    this.closeWhere(client => client.userId === userId);
  }

  closeSession(sessionId: string): void {
    this.closeWhere(client => client.sessionId === sessionId);
  }

  closeCompany(companyId: string): void {
    this.closeWhere(client => client.companyId === companyId);
  }

  /** On shutdown. An open stream would keep this process alive with nothing left to publish. */
  closeAll(): void {
    this.closeWhere(() => true);
  }

  private closeWhere(match: (client: StreamClient) => boolean): void {
    for (const client of [...this.clients.values()]) {
      if (!match(client)) continue;
      this.clients.delete(client.id);
      client.res.end();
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
