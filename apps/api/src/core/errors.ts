import { ERROR_HTTP_STATUS, type ErrorCode } from '@vsp/shared';

export interface AppErrorOptions {
  status?: number;
  details?: unknown;
  cause?: unknown;
}

/** A controlled, client-safe error. The HTTP layer renders it as the error envelope. */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details?: unknown;

  constructor(code: ErrorCode, message?: string, options: AppErrorOptions = {}) {
    super(message ?? code);
    this.name = 'AppError';
    this.code = code;
    this.status = options.status ?? ERROR_HTTP_STATUS[code];
    this.details = options.details;
    if (options.cause !== undefined) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }

  static notFound(message = 'Not found'): AppError {
    return new AppError('NOT_FOUND', message);
  }

  static forbidden(message = 'Forbidden'): AppError {
    return new AppError('FORBIDDEN', message);
  }

  static unauthenticated(message = 'Authentication required'): AppError {
    return new AppError('UNAUTHENTICATED', message);
  }

  static conflict(message = 'Conflict'): AppError {
    return new AppError('CONFLICT', message);
  }

  static businessRule(message: string, details?: unknown): AppError {
    return new AppError('BUSINESS_RULE', message, { details });
  }
}

/** Recognise a MongoDB duplicate-key error (code 11000) across driver/mongoose shapes. */
export function isDuplicateKeyError(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; current && depth < 5; depth++) {
    const e = current as { code?: number | string; cause?: unknown; message?: string };
    if (e.code === 11000 || e.code === '11000') return true;
    if (typeof e.message === 'string' && e.message.includes('E11000')) return true;
    current = e.cause;
  }
  return false;
}
