import pino from 'pino';
import { config } from '../config/env';

export const logger = pino({
  level: config.logLevel,
  base: undefined,
  timestamp: pino.stdTimeFunctions.isoTime
});

export type Logger = typeof logger;
