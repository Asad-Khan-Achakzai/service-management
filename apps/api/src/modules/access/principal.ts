import type { Types } from 'mongoose';
import type { PermissionKey } from '@vsp/shared';

/** Authenticated caller attached to the request by the auth middleware. */
export interface Principal {
  userId: string;
  realm: 'platform' | 'company';
  companyId: Types.ObjectId | null;
  roleId: string | null;
  permissions: Set<string>;
  rank: number;
  isOwner: boolean;
  assignableRoleIds: string[];
  sessionId: string;
  sessionGeneration: number;
  pendingChallenge: string | null;
  supportReadOnly: boolean;
  supportAccessId?: string;
  label: string;
}

export interface PublicUser {
  id: string;
  realm: 'platform' | 'company';
  companyId: string | null;
  name: string;
  email: string | null;
  pendingEmail?: string | null;
  phone: string | null;
  roleId: string | null;
  status: string;
  permissionKeys?: string[];
  employeeId?: string | null;
  photoAttachmentId?: string | null;
}

export interface SessionView {
  user: PublicUser;
  permissions: PermissionKey[] | string[];
  assignableRoles: Array<{ id: string; name: string; rank: number }>;
  company: {
    id: string;
    legalName: string;
    tradingName: string;
    slug: string;
    currency: string;
    timezone: string;
    status: string;
    settings: { managerCreation: string; locale: string };
    modules: Record<string, boolean>;
    logoAttachmentId?: string | null;
  } | null;
  support: { id: string; companyId: string; expiresAt: string; readOnly: true } | null;
  pendingChallenge: string | null;
  employeeId?: string | null;
  photoAttachmentId?: string | null;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: Principal;
    }
  }
}
