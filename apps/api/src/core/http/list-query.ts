import { Types } from 'mongoose';

export interface CursorPage {
  paginated: boolean;
  limit: number;
  cursor?: string;
}

export function readCursorPage(query: Record<string, unknown>): CursorPage {
  const rawLimit = query.limit;
  const rawCursor = query.cursor;
  const paginated = rawLimit != null || rawCursor != null || query.paginated === '1' || query.paginated === 'true';
  const parsed = rawLimit == null ? 20 : Number(rawLimit);
  const limit = Number.isFinite(parsed) ? Math.min(50, Math.max(1, Math.trunc(parsed))) : 20;
  return {
    paginated,
    limit,
    cursor: typeof rawCursor === 'string' && rawCursor ? rawCursor : undefined
  };
}

export function cursorFilter(cursor?: string, field = 'createdAt'): Record<string, unknown> {
  if (!cursor) return {};
  const [stamp, id] = cursor.split('_');
  if (!stamp || !id || !Types.ObjectId.isValid(id)) return {};
  const at = new Date(stamp);
  if (Number.isNaN(at.getTime())) return {};
  return {
    $or: [{ [field]: { $lt: at } }, { [field]: at, _id: { $lt: new Types.ObjectId(id) } }]
  };
}

export function encodeCursor(stamp: Date | undefined, id: unknown): string {
  return `${(stamp ?? new Date(0)).toISOString()}_${String(id)}`;
}

export function combineFilters(...parts: Array<Record<string, unknown> | undefined>): Record<string, unknown> {
  const clauses = parts.filter((part): part is Record<string, unknown> => Boolean(part && Object.keys(part).length));
  if (clauses.length === 0) return {};
  if (clauses.length === 1) return clauses[0]!;
  return { $and: clauses };
}

export function pageResult<T extends { createdAt?: Date; checkInAt?: Date; _id: unknown }>(
  rows: T[],
  limit: number,
  field: 'createdAt' | 'checkInAt' = 'createdAt'
): { items: T[]; nextCursor: string | null; hasMore: boolean } {
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const last = items[items.length - 1];
  const stamp = last ? (field === 'checkInAt' ? last.checkInAt : last.createdAt) : undefined;
  return {
    items,
    nextCursor: hasMore && last ? encodeCursor(stamp, last._id) : null,
    hasMore
  };
}
