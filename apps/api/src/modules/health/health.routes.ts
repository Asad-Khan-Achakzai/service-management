import { Router } from 'express';
import { isMongoConnected } from '../../core/db/mongo';
import { asyncHandler } from '../../core/http/async-handler';
import { sendData } from '../../core/http/respond';

export const healthRouter = Router();

healthRouter.get(
  '/health',
  asyncHandler(async (_req, res) => {
    sendData(res, {
      status: 'ok',
      db: isMongoConnected() ? 'connected' : 'disconnected',
      time: new Date().toISOString()
    });
  })
);
