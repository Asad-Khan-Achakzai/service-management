import type { Response } from 'express';

export interface ListMeta {
  page?: number;
  limit?: number;
  total?: number;
  nextCursor?: string | null;
  hasMore?: boolean;
}

/** Standard success envelope: `{ data, meta }` (plan section 15). */
export function sendData<T>(res: Response, data: T, meta?: ListMeta, status = 200): Response {
  return res.status(status).json(meta === undefined ? { data } : { data, meta });
}
