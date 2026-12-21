import mongoose, { Schema, type Model } from 'mongoose';
import { AppError } from '../errors';
import { getTenantContext, requireTenantContext } from './tenant-context';

/**
 * Enforces tenant isolation below the controllers (plan section 13):
 *  - every query/update/delete/count/distinct gets a `companyId` filter from context;
 *  - inserts get `companyId` set from context and may not cross it;
 *  - aggregations get a leading `companyId` match (or it is injected into `$geoNear`),
 *    and any `$lookup`/`$unionWith`/`$graphLookup` must carry its own `companyId` or the
 *    pipeline is refused (fail closed).
 * A missing context is an exception, not an unfiltered query.
 */

const QUERY_HOOKS = [
  'count',
  'countDocuments',
  'deleteMany',
  'deleteOne',
  'distinct',
  'find',
  'findOne',
  'findOneAndDelete',
  'findOneAndReplace',
  'findOneAndUpdate',
  'replaceOne',
  'updateMany',
  'updateOne'
] as const;

const CROSS_COLLECTION_STAGES = ['$lookup', '$unionWith', '$graphLookup'] as const;

export function tenantPlugin(schema: Schema): void {
  if (!schema.path('companyId')) {
    schema.add({ companyId: { type: Schema.Types.ObjectId, required: true } });
  }
  schema.index({ companyId: 1 });

  schema.pre(QUERY_HOOKS as any, function (this: mongoose.Query<unknown, unknown>) {
    const ctx = requireTenantContext();
    this.where({ companyId: ctx.companyId });
  });

  schema.pre('aggregate', function (this: mongoose.Aggregate<unknown[]>) {
    const ctx = requireTenantContext();
    const pipeline = this.pipeline() as Array<Record<string, any>>;

    const first = pipeline[0];
    if (first && typeof first === 'object' && '$geoNear' in first) {
      const geo = first['$geoNear'] as { query?: Record<string, unknown> };
      geo.query = { ...(geo.query ?? {}), companyId: ctx.companyId };
    } else {
      pipeline.unshift({ $match: { companyId: ctx.companyId } });
    }

    for (const stage of pipeline) {
      for (const op of CROSS_COLLECTION_STAGES) {
        if (stage && Object.prototype.hasOwnProperty.call(stage, op)) {
          const json = JSON.stringify(stage[op]);
          if (!json.includes('companyId')) {
            throw new AppError(
              'CROSS_TENANT_AGGREGATION',
              `${op} in a tenant aggregation must carry a companyId condition`
            );
          }
        }
      }
    }
  });

  // Inject before validation: `pre('save')` runs too late (validate runs first),
  // which is why Model.create / doc.save would fail with "companyId is required".
  schema.pre('validate', function (this: any) {
    if (!this.isNew) return;
    applyTenantCompanyId(this);
  });

  schema.pre('insertMany', function (next: (err?: any) => void, docs: any) {
    try {
      for (const doc of docs as any[]) {
        applyTenantCompanyId(doc);
      }
      next();
    } catch (err) {
      next(err);
    }
  });
}

function applyTenantCompanyId(doc: { companyId?: unknown }): void {
  const ctx = requireTenantContext();
  if (doc.companyId == null) {
    doc.companyId = ctx.companyId;
  } else if (String(doc.companyId) !== String(ctx.companyId)) {
    throw new AppError('TENANT_CONTEXT_MISSING', 'companyId does not match the active tenant context');
  }
}

/**
 * Define a tenant-scoped model (plugin applied). Guards against model recompilation,
 * which matters when the test runner loads modules more than once.
 *
 * Important: do NOT call `mongoose.model<T>(...)`. Recent mongoose 8.x typings make
 * that generic path OOM the TypeScript compiler (github.com/Automattic/mongoose/issues/15681).
 * Cast the untyped `model()` result instead.
 */
export function tenantModel<T>(name: string, schema: Schema): Model<T> {
  // `schema.plugins` exists at runtime but is not on the public Schema typings.
  const registered = (schema as any).plugins as Array<{ fn?: unknown }> | undefined;
  const applied = Array.isArray(registered) && registered.some(p => p.fn === tenantPlugin);
  if (!applied) {
    schema.plugin(tenantPlugin);
  }
  if (mongoose.models[name]) {
    return mongoose.models[name] as Model<T>;
  }
  return mongoose.model(name, schema) as Model<T>;
}

/** Define a global (non-tenant) model, e.g. platform collections and infrastructure. */
export function globalModel<T>(name: string, schema: Schema): Model<T> {
  if (mongoose.models[name]) {
    return mongoose.models[name] as Model<T>;
  }
  return mongoose.model(name, schema) as Model<T>;
}

/** Verify a value belongs to the active tenant; used where a cross-tenant id is suspected. */
export function assertSameTenant(companyId: unknown): void {
  const ctx = getTenantContext();
  if (ctx && companyId != null && String(companyId) !== String(ctx.companyId)) {
    throw AppError.notFound();
  }
}
