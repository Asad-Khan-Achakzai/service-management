import { Router, type Request, type Response } from 'express';
import { randomUUID } from 'node:crypto';
import { authenticate } from '../../core/auth/authenticate';
import { hub } from '../../core/realtime/hub';

export const streamRouter = Router();

/**
 * Authenticated Server-Sent Events (plan sections 16 and 24).
 * The connection is registered with the in-process hub so outbox events for this
 * company, user and permission set are written as they are relayed.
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

  const unsubscribe = hub.register({
    id: randomUUID(),
    companyId: String(req.auth.companyId),
    userId: req.auth.userId,
    permissions: req.auth.permissions,
    res
  });

  const interval = setInterval(() => {
    res.write(`event: ping\n`);
    res.write(`data: ${JSON.stringify({ at: new Date().toISOString() })}\n\n`);
  }, 15000);

  req.on('close', () => {
    clearInterval(interval);
    unsubscribe();
    res.end();
  });
});
