import type { ClientSession } from 'mongoose';
import { hub } from '../../core/realtime/hub';

/**
 * Close live streams after access was revoked. Inside a transaction the close waits for the
 * commit; if it closed first, the browser could reconnect while its session still looked valid.
 */
export function endStreams(target: { userId?: unknown; sessionIds?: unknown[] }, session?: ClientSession): void {
  const close = () => {
    if (target.userId) hub.closeUser(String(target.userId));
    for (const id of target.sessionIds ?? []) hub.closeSession(String(id));
  };
  if (session?.inTransaction()) session.once('ended', close);
  else close();
}
