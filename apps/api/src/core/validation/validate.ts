import type { NextFunction, Request, Response } from 'express';
import { ZodError, type ZodTypeAny, z } from 'zod';

export interface RequestSchemas {
  body?: ZodTypeAny;
  query?: ZodTypeAny;
  params?: ZodTypeAny;
}

/**
 * Validate and coerce request parts with Zod. Unknown fields are rejected by using
 * `.strict()` object schemas where appropriate. On failure the error middleware renders
 * a 400 VALIDATION envelope (plan section 22).
 */
export function validate(schemas: RequestSchemas) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      if (schemas.params) req.params = schemas.params.parse(req.params) as typeof req.params;
      if (schemas.query) {
        // req.query is a read-only getter on Express 5 in some setups; assign defensively.
        const parsed = schemas.query.parse(req.query);
        Object.defineProperty(req, 'query', { value: parsed, configurable: true, enumerable: true });
      }
      if (schemas.body) req.body = schemas.body.parse(req.body);
      next();
    } catch (err) {
      next(err instanceof ZodError ? err : err);
    }
  };
}

/** Common reusable pieces. */
export const zObjectId = z
  .string()
  .regex(/^[a-fA-F0-9]{24}$/, 'must be a 24-character hex ObjectId');

export const zPagination = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  sort: z.string().optional(),
  q: z.string().optional()
});
