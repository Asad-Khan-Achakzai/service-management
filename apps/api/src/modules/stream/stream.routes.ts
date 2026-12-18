import { Router, type Request, type Response } from 'express';

export const streamRouter = Router();

/**
 * Server-Sent Events endpoint (plan section 16).
 *
 * P0 scope: prove SSE works through the same-origin proxy. It opens the stream, sends an
 * initial comment and periodic `ping` events so a client (and the proxy) can be verified.
 * P1 replaces this with an authenticated, permission-filtered subscription that registers
 * the connection with the realtime hub so outbox-relayed events are delivered.
 */
streamRouter.get('/stream', (req: Request, res: Response) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.write(': connected\n\n');

  const interval = setInterval(() => {
    res.write(`event: ping\n`);
    res.write(`data: ${JSON.stringify({ at: new Date().toISOString() })}\n\n`);
  }, 15000);

  req.on('close', () => {
    clearInterval(interval);
    res.end();
  });
});
