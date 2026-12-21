import type { Server } from 'node:http';
import { createApp } from './app';
import { config } from './config/env';
import { connectMongo, disconnectMongo } from './core/db/mongo';
import { logger } from './core/logger';
import { startOutboxRelay, stopOutboxRelay } from './core/outbox/relay';
import { startScheduler, stopScheduler } from './core/queue/scheduler';
import { startWorker, stopWorker } from './core/queue/worker';
import { ensurePlatformSeed } from './modules/access/company-admin';

export interface RunningServer {
  server: Server;
  stop: () => Promise<void>;
}

/** Connect the database, start background processing, and begin listening. */
export async function start(): Promise<RunningServer> {
  await connectMongo();
  await ensurePlatformSeed(config.seedPlatformEmail, config.seedPlatformPassword);

  // Build the app first so module job handlers are registered before the worker polls.
  const app = createApp();
  startOutboxRelay();
  startWorker();
  startScheduler();
  const server = await new Promise<Server>(resolve => {
    const s = app.listen(config.port, () => {
      logger.info({ port: config.port }, 'api listening');
      resolve(s);
    });
  });

  const stop = async (): Promise<void> => {
    stopScheduler();
    stopWorker();
    stopOutboxRelay();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await disconnectMongo();
  };

  return { server, stop };
}

export function registerShutdown(running: RunningServer): void {
  const shutdown = (signal: string) => {
    logger.info({ signal }, 'shutting down');
    running
      .stop()
      .then(() => process.exit(0))
      .catch(err => {
        logger.error({ err }, 'shutdown failed');
        process.exit(1);
      });
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
