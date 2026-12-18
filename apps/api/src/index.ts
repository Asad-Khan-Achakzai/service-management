import { logger } from './core/logger';
import { registerShutdown, start } from './server';

start()
  .then(running => {
    registerShutdown(running);
  })
  .catch(err => {
    logger.error({ err }, 'failed to start api');
    process.exit(1);
  });
