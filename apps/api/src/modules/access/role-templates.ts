import { COMPANY_PERMISSION_KEYS, type PermissionKey } from '@vsp/shared';

/**
 * Role templates created with every company.
 * Company Admin holds every company-realm key.
 * Manager does not receive `managers.create` or `roles.manage`; Company Admin turns those on.
 */
export interface RoleTemplate {
  name: string;
  rank: number;
  isOwnerRole: boolean;
  keys: readonly PermissionKey[];
}

const MANAGER_KEYS = [
  'users.view',
  'users.invite',
  'users.manage',
  'users.assign_role',
  'drivers.create',
  'employees.manage',
  'documents.view',
  'documents.manage',
  'attendance.view',
  'attendance.decide',
  'tracking.view',
  'customers.manage',
  'catalogue.manage',
  'services.view',
  'services.create',
  'services.edit',
  'services.cancel',
  'services.review',
  'services.discount',
  'dispatch.assign',
  'dispatch.override',
  'fleet.manage',
  'assets.manage',
  'expenses.create',
  'expenses.approve'
] as const satisfies readonly PermissionKey[];

export const ROLE_TEMPLATES: readonly RoleTemplate[] = [
  { name: 'Company Admin', rank: 100, isOwnerRole: true, keys: COMPANY_PERMISSION_KEYS },
  { name: 'Manager', rank: 60, isOwnerRole: false, keys: MANAGER_KEYS },
  { name: 'Driver', rank: 10, isOwnerRole: false, keys: [] }
];

export const RETIRED_TEMPLATE_NAMES = ['Accountant', 'Dispatcher'] as const;

export const MANAGER_RANK = 60;
