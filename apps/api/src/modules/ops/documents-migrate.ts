import { Company, Role } from '../access/models';
import { runAsSystem } from '../../core/db/tenant-context';
import { logger } from '../../core/logger';
import { SchemaMigration } from './attendance-migrate';

const DOCUMENT_KEYS = ['documents.view', 'documents.manage'] as const;

export interface DocumentPermissionMigrationReport {
  affected: Array<{ companyId: string; roleId: string; roleName: string; added: string[] }>;
}

async function applyOnce<T>(key: string, run: () => Promise<T>): Promise<T> {
  const existing = await SchemaMigration.findOne({ key });
  if (existing) return existing.report as T;
  const report = await run();
  await SchemaMigration.create({ key, appliedAt: new Date(), report });
  return report;
}

export async function migrateDocumentPermissions(): Promise<DocumentPermissionMigrationReport> {
  const companies = await Company.find({}).select('_id');
  const affected: DocumentPermissionMigrationReport['affected'] = [];
  for (const company of companies) {
    await runAsSystem(company._id, 'migrate.documents.permissions', async () => {
      const roles = await Role.find({
        $or: [{ isOwnerRole: true }, { name: 'Manager', isSystemTemplate: true, isOwnerRole: false }]
      });
      for (const role of roles) {
        const added = DOCUMENT_KEYS.filter(key => !role.permissionKeys.includes(key));
        if (!added.length) continue;
        role.permissionKeys = [...role.permissionKeys, ...added];
        await role.save();
        affected.push({
          companyId: String(company._id),
          roleId: String(role._id),
          roleName: role.name,
          added: [...added]
        });
      }
    });
  }
  return { affected };
}

export async function runDocumentMigrations(): Promise<unknown> {
  const permissionReport = await applyOnce('2026-12-documents-permissions', migrateDocumentPermissions);
  logger.info({ permissionReport }, 'document migrations applied');
  return { permissionReport };
}
