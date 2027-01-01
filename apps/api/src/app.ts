import express, { type Express, Router } from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import helmet from 'helmet';
import { config } from './config/env';
import { csrfOrigin } from './core/auth/http';
import { errorMiddleware, notFoundHandler } from './core/http/error-middleware';
import { requestContext } from './core/http/request-context';
import { healthRouter } from './modules/health/health.routes';
import { streamRouter } from './modules/stream/stream.routes';
import { accessRouter } from './modules/access/access.routes';
import { opsRouter } from './modules/ops/ops.routes';
import { notificationsRouter } from './modules/notifications/notifications.routes';
import './modules/notifications/business-events';
import { pushRouter } from './modules/notifications/push.routes';
import { announcementsRouter } from './modules/notifications/announcements.routes';

/** Build the Express app. Routes are mounted under `/api/v1`. */
export function createApp(): Express {
  const app = express();

  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(
    cors({
      origin: config.webOrigin,
      credentials: true
    })
  );
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false }));
  app.use(cookieParser());
  app.use(requestContext);
  app.use(csrfOrigin);

  const v1 = Router();
  v1.use(healthRouter);
  v1.use(accessRouter);
  v1.use(announcementsRouter);
  v1.use(notificationsRouter);
  v1.use(pushRouter);
  v1.use(opsRouter);
  v1.use(streamRouter);

  app.use('/api/v1', v1);

  app.use(notFoundHandler);
  app.use(errorMiddleware);

  return app;
}
