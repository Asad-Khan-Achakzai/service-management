import { Router, type Request, type Response } from 'express';
import { randomUUID } from 'node:crypto';
import { authenticate, loadPrincipal } from '../../core/auth/authenticate';
import { hub, type StreamClient } from '../../core/realtime/hub';

export const streamRouter = Router();

const PING_MS = 15_000;
const RECHECK_EVERY_PINGS = 4;

/**
 * Authenticated Server-Sent Events (plan sections 16 and 24).
 * Browsers use a native EventSource with the httpOnly session cookie, so no token appears in
 * the URL. The session is checked again every minute, and revocation closes the stream at once.
 */
streamRouter.get('/stream', authenticate, (req: Request, res: Response) => {
  if (!req.auth?.companyId) {
    res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Forbidden', requestId: req.id }
    });
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.write(': connected\n\n');

  const client: StreamClient = {
    id: randomUUID(),
    companyId: String(req.auth.companyId),
    userId: req.auth.userId,
    sessionId: req.auth.sessionId,
    permissions: req.auth.permissions,
    res
  };
  const unsubscribe = hub.register(client);

  let pings = 0;
  const stop = () => {
    clearInterval(interval);
    unsubscribe();
    if (!res.writableEnded) res.end();
  };
  const interval = setInterval(() => {
    if (res.writableEnded) {
      stop();
      return;
    }
    res.write(`event: ping\n`);
    res.write(`data: ${JSON.stringify({ at: new Date().toISOString() })}\n\n`);
    pings += 1;
    if (pings % RECHECK_EVERY_PINGS !== 0) return;
    loadPrincipal(req)
      .then(principal => {
        if (String(principal.companyId) !== client.companyId) stop();
        else client.permissions = principal.permissions;
      })
      .catch(stop);
  }, PING_MS);

  req.on('close', stop);
});
