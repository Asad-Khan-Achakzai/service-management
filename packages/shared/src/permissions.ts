/**
 * Permission registry (plan section 8).
 *
 * Permissions are code-defined keys (`module.action`). A key that no code checks
 * cannot exist, which is why permissions are not a database collection.
 *
 * Classes:
 *  - `platform`: only valid in the platform realm; a company role can never hold one.
 *  - `owner_only`: only the protected Owner role may hold these; refused in any other role.
 *  - `delegable`: an owner may place these in any role. `sensitive` ones are highlighted
 *    in the role editor and notified to the owner when granted.
 */

export type PermissionClass = 'platform' | 'owner_only' | 'delegable';

export interface PermissionMeta {
  readonly class: PermissionClass;
  readonly sensitive?: boolean;
  readonly description: string;
}

export const PERMISSIONS = {
  // --- Platform realm ---
  'platform.companies': { class: 'platform', description: 'Manage companies' },
  'platform.companies.status': { class: 'platform', description: 'Change company status' },
  'platform.users': { class: 'platform', description: 'Manage platform users' },
  'platform.audit': { class: 'platform', description: 'Read platform audit log' },
  'platform.support': { class: 'platform', description: 'Request tenant support access' },
  'platform.jobs': { class: 'platform', description: 'Inspect and requeue background jobs' },

  // --- Owner-only (company realm) ---
  'owners.manage': { class: 'owner_only', sensitive: true, description: 'Add or remove owners, transfer ownership' },
  'roles.delegation.manage': { class: 'owner_only', sensitive: true, description: 'Set rank and assignable roles per role' },
  'support_access.decide': { class: 'owner_only', sensitive: true, description: 'Approve or decline platform support access' },
  'company.modules.manage': { class: 'owner_only', sensitive: true, description: 'Enable or disable company modules' },

  // --- User and role management (delegable) ---
  'users.view': { class: 'delegable', description: 'List users' },
  'users.invite': { class: 'delegable', sensitive: true, description: 'Invite staff into assignable roles' },
  'users.manage': { class: 'delegable', sensitive: true, description: 'Edit, suspend, reset lower-rank accounts' },
  'users.assign_role': { class: 'delegable', sensitive: true, description: 'Change the role of lower-rank accounts' },
  'drivers.create': { class: 'delegable', sensitive: true, description: 'Create employee, driver profile and login' },
  'managers.create': { class: 'delegable', sensitive: true, description: 'Create or invite accounts at own rank' },
  'roles.view': { class: 'delegable', description: 'View roles' },
  'roles.manage': { class: 'delegable', sensitive: true, description: 'Create and edit roles within the grant ceiling' },
  'settings.manage': { class: 'delegable', sensitive: true, description: 'Edit company settings' },
  'audit.view': { class: 'delegable', sensitive: true, description: 'Read the company audit log' },

  // --- Workforce ---
  'employees.manage': { class: 'delegable', sensitive: true, description: 'Manage employees' },
  'documents.view': { class: 'delegable', sensitive: true, description: 'View identity, licence, and fleet documents' },
  'documents.manage': { class: 'delegable', sensitive: true, description: 'Upload and remove identity, licence, and fleet documents' },
  'compensation.manage': { class: 'delegable', sensitive: true, description: 'Manage compensation agreements' },
  'schedules.manage': { class: 'delegable', description: 'Manage shifts and rosters' },
  'attendance.view': { class: 'delegable', description: 'View attendance' },
  'attendance.decide': { class: 'delegable', description: 'Decide attendance and leave requests' },
  'tracking.view': { class: 'delegable', description: 'View live tracking and presence' },
  'tracking.history': { class: 'delegable', sensitive: true, description: 'View driver location history' },

  // --- Customers and catalogue ---
  'customers.manage': { class: 'delegable', description: 'Manage customers and vehicles' },
  'catalogue.manage': { class: 'delegable', description: 'Manage service categories and types' },

  // --- Services and dispatch ---
  'services.view': { class: 'delegable', description: 'View services' },
  'services.create': { class: 'delegable', description: 'Create services' },
  'services.edit': { class: 'delegable', description: 'Edit services' },
  'services.cancel': { class: 'delegable', description: 'Cancel services' },
  'services.review': { class: 'delegable', description: 'Verify completed services' },
  'services.discount': { class: 'delegable', description: 'Apply discounts' },
  'dispatch.assign': { class: 'delegable', description: 'Assign drivers' },
  'dispatch.override': { class: 'delegable', description: 'Override dispatch recommendations' },

  // --- Fleet and assets ---
  'fleet.manage': { class: 'delegable', description: 'Manage vehicles' },
  'assets.manage': { class: 'delegable', description: 'Manage assets and movements' },
  'assets.dispose': { class: 'delegable', sensitive: true, description: 'Dispose of assets' },

  // --- Finance ---
  'finance.accounts.manage': { class: 'delegable', sensitive: true, description: 'Manage the chart of accounts' },
  'finance.opening.post': { class: 'delegable', sensitive: true, description: 'Post opening balances' },
  'finance.journal.post': { class: 'delegable', sensitive: true, description: 'Post manual journals' },
  'finance.reverse': { class: 'delegable', sensitive: true, description: 'Reverse journals and payments' },
  'finance.refund': { class: 'delegable', sensitive: true, description: 'Issue refunds' },
  'finance.period.close': { class: 'delegable', sensitive: true, description: 'Lock accounting periods' },
  'finance.period.unlock': { class: 'delegable', sensitive: true, description: 'Unlock accounting periods' },
  'finance.reports.view': { class: 'delegable', sensitive: true, description: 'View financial reports and dashboards' },
  'finance.integrity.run': { class: 'delegable', sensitive: true, description: 'Run the integrity check' },
  'finance.payments.record': { class: 'delegable', description: 'Record customer payments' },
  'finance.settlements.view': { class: 'delegable', sensitive: true, description: 'View driver finance accounts' },
  'finance.settlements.create': { class: 'delegable', sensitive: true, description: 'Create driver settlements' },
  'finance.settlements.approve': { class: 'delegable', sensitive: true, description: 'Approve driver settlements' },
  'finance.handover.receive': { class: 'delegable', sensitive: true, description: 'Receive driver cash handovers' },
  'finance.partners.manage': { class: 'delegable', sensitive: true, description: 'Manage partners and profit sharing' },

  // --- Expenses ---
  'expenses.create': { class: 'delegable', description: 'Create expenses' },
  'expenses.approve': { class: 'delegable', description: 'Approve expenses' },
  'expenses.post': { class: 'delegable', sensitive: true, description: 'Post expenses to the ledger' },

  // --- Notifications ---
  'announcements.manage': { class: 'delegable', description: 'Publish and withdraw company announcements' }
} as const satisfies Record<string, PermissionMeta>;

export type PermissionKey = keyof typeof PERMISSIONS;

export const ALL_PERMISSION_KEYS = Object.keys(PERMISSIONS) as PermissionKey[];

export function permissionMeta(key: PermissionKey): PermissionMeta {
  return PERMISSIONS[key];
}

export function isPlatformPermission(key: string): boolean {
  return PERMISSIONS[key as PermissionKey]?.class === 'platform';
}

export function isOwnerOnlyPermission(key: string): boolean {
  return PERMISSIONS[key as PermissionKey]?.class === 'owner_only';
}

export function isDelegablePermission(key: string): boolean {
  return PERMISSIONS[key as PermissionKey]?.class === 'delegable';
}

export function isSensitivePermission(key: string): boolean {
  if (!isKnownPermission(key)) return false;
  return permissionMeta(key).sensitive === true;
}

export function isKnownPermission(key: string): key is PermissionKey {
  return Object.prototype.hasOwnProperty.call(PERMISSIONS, key);
}

/** Keys an owner role always holds: every company-realm key (platform keys excluded). */
export const COMPANY_PERMISSION_KEYS = ALL_PERMISSION_KEYS.filter(k => !isPlatformPermission(k));

export const PLATFORM_PERMISSION_KEYS = ALL_PERMISSION_KEYS.filter(isPlatformPermission);
