import type { ErrorRequestHandler, NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import type { ErrorCode } from '@vsp/shared';
import { AppError, isDuplicateKeyError } from '../errors';
import { logger } from '../logger';
import { validationSummary } from './validation-messages';

interface ErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    details?: unknown;
    requestId: string;
  };
}

export const notFoundHandler = (req: Request, res: Response): void => {
  res.status(404).json({
    error: {
      code: 'NOT_FOUND',
      message: `No route for ${req.method} ${req.path}`,
      requestId: req.id
    }
  } satisfies ErrorBody);
};

// Express identifies error middleware by its four-argument signature.
export const errorMiddleware: ErrorRequestHandler = (err, req: Request, res: Response, _next: NextFunction) => {
  let status = 500;
  let code: ErrorCode = 'INTERNAL';
  let message = 'Internal server error';
  let details: unknown;

  if (err instanceof ZodError) {
    status = 400;
    code = 'VALIDATION';
    const summary = validationSummary(err.issues);
    message = summary.message;
    details = summary.details;
  } else if (err instanceof AppError) {
    status = err.status;
    code = err.code;
    message = err.message;
    details = err.details;
  } else if (isDuplicateKeyError(err)) {
    status = 409;
    code = 'DUPLICATE';
    message = 'A record with the same unique value already exists';
  }

  if (status >= 500) {
    logger.error({ err, requestId: req.id, path: req.path, method: req.method }, 'request failed');
  }

  const body: ErrorBody = { error: { code, message, requestId: req.id ?? 'unknown' } };
  if (details !== undefined) body.error.details = details;
  res.status(status).json(body);
};
