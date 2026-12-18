import { requireTenantContext } from './tenant-context';

/**
 * Merge the active tenant's `companyId` into a raw filter. Use this for the rare paths
 * that must touch a model's underlying collection or run bulk operations, which the
 * mongoose query middleware does not cover (plan section 13). A lint rule should ban
 * direct `.collection` access outside this helper.
 */
export function withTenantFilter<T extends Record<string, unknown>>(filter: T): T & { companyId: unknown } {
  const ctx = requireTenantContext();
  return { ...filter, companyId: ctx.companyId };
}
