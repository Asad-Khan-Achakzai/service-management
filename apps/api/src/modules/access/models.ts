import { Schema, type Types } from 'mongoose';
import { ApprovalStatus, CompanyStatus, UserStatus } from '@vsp/shared';
import { globalModel, tenantModel } from '../../core/db/tenant-plugin';

export type ManagerCreation = 'not_allowed' | 'owner_approval' | 'allowed';

export interface CompanyDoc {
  legalName: string;
  tradingName: string;
  slug: string;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  currency: string;
  timezone: string;
  status: string;
  settings: {
    managerCreation: ManagerCreation;
    locale: string;
  };
  policies?: Record<string, unknown>;
  modules: Record<string, boolean>;
  sessionGeneration: number;
  logoAttachmentId?: Types.ObjectId | null;
  createdAt?: Date;
  updatedAt?: Date;
}

const companySchema = new Schema<CompanyDoc>(
  {
    legalName: { type: String, required: true },
    tradingName: { type: String, required: true },
    slug: { type: String, required: true },
    email: { type: String, default: null },
    phone: { type: String, default: null },
    address: { type: String, default: null },
    currency: { type: String, required: true, default: 'AED' },
    timezone: { type: String, required: true, default: 'Asia/Dubai' },
    status: { type: String, required: true, default: CompanyStatus.Active },
    settings: {
      managerCreation: { type: String, required: true, default: 'not_allowed' },
      locale: { type: String, required: true, default: 'en' }
    },
    /**
     * Unconfirmed financial and operational policies. Defaults are the conservative
     * choices in plan section 28 and can be changed without a schema migration.
     */
    policies: { type: Schema.Types.Mixed, default: () => ({}) },
    modules: { type: Schema.Types.Mixed, default: {} },
    sessionGeneration: { type: Number, required: true, default: 0 },
    logoAttachmentId: { type: Schema.Types.ObjectId, default: null }
  },
  { timestamps: true }
);
companySchema.index({ slug: 1 }, { unique: true });

export const Company = globalModel<CompanyDoc>('Company', companySchema);

export interface UserDoc {
  realm: 'platform' | 'company';
  companyId: Types.ObjectId | null;
  employeeId?: Types.ObjectId | null;
  name: string;
  email?: string | null;
  emailNormalized?: string | null;
  pendingEmail?: string | null;
  pendingEmailNormalized?: string | null;
  emailChange?: { tokenHash: string; expiresAt: Date; requestedBy?: string | null } | null;
  phone?: string | null;
  phoneNormalized?: string | null;
  passwordHash?: string | null;
  passwordReset?: { tokenHash: string; expiresAt: Date } | null;
  roleId?: Types.ObjectId | null;
  permissionKeys: string[];
  status: string;
  invitedBy?: Types.ObjectId | null;
  lastLoginAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

const userSchema = new Schema<UserDoc>(
  {
    realm: { type: String, required: true },
    companyId: { type: Schema.Types.ObjectId, default: null },
    employeeId: { type: Schema.Types.ObjectId, default: null },
    name: { type: String, required: true },
    email: { type: String, default: null },
    emailNormalized: { type: String, default: null },
    pendingEmail: { type: String, default: null },
    pendingEmailNormalized: { type: String, default: null },
    emailChange: {
      type: {
        tokenHash: { type: String, required: true },
        expiresAt: { type: Date, required: true },
        requestedBy: { type: String, default: null }
      },
      default: null
    },
    phone: { type: String, default: null },
    phoneNormalized: { type: String, default: null },
    passwordHash: { type: String, default: null },
    passwordReset: {
      type: {
        tokenHash: { type: String, required: true },
        expiresAt: { type: Date, required: true }
      },
      default: null
    },
    roleId: { type: Schema.Types.ObjectId, default: null },
    permissionKeys: { type: [String], default: [] },
    status: { type: String, required: true, default: UserStatus.Active },
    invitedBy: { type: Schema.Types.ObjectId, default: null },
    lastLoginAt: { type: Date, default: null }
  },
  { timestamps: true }
);

userSchema.index(
  { emailNormalized: 1 },
  { unique: true, partialFilterExpression: { emailNormalized: { $type: 'string' } } }
);
userSchema.index(
  { pendingEmailNormalized: 1 },
  { unique: true, partialFilterExpression: { pendingEmailNormalized: { $type: 'string' } } }
);
userSchema.index(
  { companyId: 1, phoneNormalized: 1 },
  { unique: true, partialFilterExpression: { realm: 'company', phoneNormalized: { $type: 'string' } } }
);

export const User = globalModel<UserDoc>('User', userSchema);

export interface RoleDoc {
  companyId: Types.ObjectId;
  name: string;
  permissionKeys: string[];
  rank: number;
  assignableRoleIds: Types.ObjectId[];
  isOwnerRole: boolean;
  isSystemTemplate: boolean;
  isRetired: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

const roleSchema = new Schema<RoleDoc>(
  {
    name: { type: String, required: true },
    permissionKeys: { type: [String], default: [] },
    rank: { type: Number, required: true },
    assignableRoleIds: { type: [Schema.Types.ObjectId], default: [] },
    isOwnerRole: { type: Boolean, required: true, default: false },
    isSystemTemplate: { type: Boolean, required: true, default: false },
    isRetired: { type: Boolean, required: true, default: false }
  },
  { timestamps: true }
);
roleSchema.index({ companyId: 1, name: 1 }, { unique: true });

export const Role = tenantModel<RoleDoc>('Role', roleSchema);

export interface InvitationDoc {
  companyId: Types.ObjectId;
  userId: Types.ObjectId;
  email?: string | null;
  phone?: string | null;
  roleId: Types.ObjectId;
  invitedBy: Types.ObjectId;
  tokenHash: string;
  expiresAt: Date;
  acceptedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

const invitationSchema = new Schema<InvitationDoc>(
  {
    userId: { type: Schema.Types.ObjectId, required: true },
    email: { type: String, default: null },
    phone: { type: String, default: null },
    roleId: { type: Schema.Types.ObjectId, required: true },
    invitedBy: { type: Schema.Types.ObjectId, required: true },
    tokenHash: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    acceptedAt: { type: Date, default: null }
  },
  { timestamps: true }
);
invitationSchema.index({ tokenHash: 1 }, { unique: true });
invitationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const Invitation = tenantModel<InvitationDoc>('Invitation', invitationSchema);

export interface SessionDoc {
  tokenHash: string;
  kind: 'browser' | 'access';
  userId: Types.ObjectId;
  companyId: Types.ObjectId | null;
  sessionGeneration: number;
  userAgent?: string | null;
  lastSeenAt: Date;
  pendingChallenge: string | null;
  expiresAt: Date;
  revokedAt?: Date | null;
  createdAt?: Date;
}

const sessionSchema = new Schema<SessionDoc>(
  {
    tokenHash: { type: String, required: true },
    kind: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, required: true },
    companyId: { type: Schema.Types.ObjectId, default: null },
    sessionGeneration: { type: Number, required: true, default: 0 },
    userAgent: { type: String, default: null },
    lastSeenAt: { type: Date, required: true },
    pendingChallenge: { type: String, default: null },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
    createdAt: { type: Date, required: true, default: () => new Date() }
  },
  { versionKey: false }
);
sessionSchema.index({ tokenHash: 1 }, { unique: true });
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
sessionSchema.index({ userId: 1, revokedAt: 1 });

export const Session = globalModel<SessionDoc>('Session', sessionSchema);

export interface RefreshTokenDoc {
  tokenHash: string;
  userId: Types.ObjectId;
  companyId: Types.ObjectId | null;
  deviceId: string;
  familyId: string;
  accessSessionId?: Types.ObjectId | null;
  expiresAt: Date;
  revokedAt?: Date | null;
  replacedById?: Types.ObjectId | null;
  createdAt?: Date;
}

const refreshSchema = new Schema<RefreshTokenDoc>(
  {
    tokenHash: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, required: true },
    companyId: { type: Schema.Types.ObjectId, default: null },
    deviceId: { type: String, required: true },
    familyId: { type: String, required: true },
    accessSessionId: { type: Schema.Types.ObjectId, default: null },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
    replacedById: { type: Schema.Types.ObjectId, default: null },
    createdAt: { type: Date, required: true, default: () => new Date() }
  },
  { versionKey: false }
);
refreshSchema.index({ tokenHash: 1 }, { unique: true });
refreshSchema.index({ familyId: 1 });
refreshSchema.index({ userId: 1, deviceId: 1 });
refreshSchema.index({ accessSessionId: 1 });
refreshSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const RefreshToken = globalModel<RefreshTokenDoc>('RefreshToken', refreshSchema);

export interface SupportAccessDoc {
  companyId: Types.ObjectId;
  requesterId: Types.ObjectId;
  reason: string;
  status: 'pending' | 'approved' | 'declined' | 'revoked';
  approvedBy?: Types.ObjectId | null;
  expiresAt?: Date | null;
  decidedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

const supportSchema = new Schema<SupportAccessDoc>(
  {
    companyId: { type: Schema.Types.ObjectId, required: true },
    requesterId: { type: Schema.Types.ObjectId, required: true },
    reason: { type: String, required: true },
    status: { type: String, required: true, default: 'pending' },
    approvedBy: { type: Schema.Types.ObjectId, default: null },
    expiresAt: { type: Date, default: null },
    decidedAt: { type: Date, default: null }
  },
  { timestamps: true }
);
supportSchema.index({ companyId: 1, status: 1, createdAt: -1 });

export const SupportAccess = globalModel<SupportAccessDoc>('SupportAccess', supportSchema);

export interface ApprovalDoc {
  companyId: Types.ObjectId;
  type: string;
  permissionKey: string;
  subject?: { type: string; id: string } | null;
  requestedBy: Types.ObjectId;
  payload: Record<string, unknown>;
  status: string;
  decidedBy?: Types.ObjectId | null;
  decidedAt?: Date | null;
  note?: string | null;
  expiresAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

const approvalSchema = new Schema<ApprovalDoc>(
  {
    type: { type: String, required: true },
    permissionKey: { type: String, required: true },
    subject: {
      type: { type: String },
      id: { type: String }
    },
    requestedBy: { type: Schema.Types.ObjectId, required: true },
    payload: { type: Schema.Types.Mixed, required: true },
    status: { type: String, required: true, default: ApprovalStatus.Pending },
    decidedBy: { type: Schema.Types.ObjectId, default: null },
    decidedAt: { type: Date, default: null },
    note: { type: String, default: null },
    expiresAt: { type: Date, default: null }
  },
  { timestamps: true }
);
approvalSchema.index({ companyId: 1, status: 1, type: 1 });

export const ApprovalRequest = tenantModel<ApprovalDoc>('ApprovalRequest', approvalSchema);

export interface NotificationDoc {
  companyId: Types.ObjectId;
  userId: Types.ObjectId;
  type: string;
  title: string;
  body: string;
  link?: string | null;
  category?: string | null;
  priority?: string | null;
  destination?: { kind: string; id?: string | null } | null;
  /** False when the user hid this category. Such rows never appear or count, but still deduplicate. */
  inApp?: boolean;
  readAt?: Date | null;
  readSource?: 'inbox' | 'push' | 'system' | null;
  openedFromPushAt?: Date | null;
  /** Groups notifications about one changing subject, for example `offer:<assignmentId>`. */
  subjectKey?: string | null;
  /** Permissions of which the recipient must still hold one before a push is sent. */
  requires?: string[] | null;
  /** Values the relevance check compares again before a push is sent. */
  context?: Record<string, unknown> | null;
  announcementId?: Types.ObjectId | null;
  dedupKey: string;
  deleteAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

const notificationSchema = new Schema<NotificationDoc>(
  {
    userId: { type: Schema.Types.ObjectId, required: true },
    type: { type: String, required: true },
    title: { type: String, required: true },
    body: { type: String, required: true },
    link: { type: String, default: null },
    category: { type: String, default: null },
    priority: { type: String, default: null },
    destination: { type: new Schema({ kind: { type: String, required: true }, id: { type: String, default: null } }, { _id: false }), default: null },
    inApp: { type: Boolean, default: true },
    readAt: { type: Date, default: null },
    readSource: { type: String, default: null },
    openedFromPushAt: { type: Date, default: null },
    subjectKey: { type: String, default: null },
    requires: { type: [String], default: null },
    context: { type: Schema.Types.Mixed, default: null },
    announcementId: { type: Schema.Types.ObjectId, default: null },
    dedupKey: { type: String, required: true },
    deleteAt: { type: Date, default: null }
  },
  { timestamps: true }
);
notificationSchema.index({ companyId: 1, userId: 1, readAt: 1, createdAt: -1 });
notificationSchema.index({ companyId: 1, userId: 1, dedupKey: 1 }, { unique: true });
notificationSchema.index({ companyId: 1, userId: 1, createdAt: -1, _id: -1 });
notificationSchema.index({ companyId: 1, subjectKey: 1 }, { partialFilterExpression: { subjectKey: { $type: 'string' } } });
notificationSchema.index({ companyId: 1, announcementId: 1 }, { partialFilterExpression: { announcementId: { $type: 'objectId' } } });
notificationSchema.index({ deleteAt: 1 }, { expireAfterSeconds: 0 });

export const Notification = tenantModel<NotificationDoc>('Notification', notificationSchema);

/** Cross-field uniqueness lock so an active email and a pending change cannot claim the same address. */
export interface EmailClaimDoc {
  emailNormalized: string;
  userId: Types.ObjectId;
  kind: 'active' | 'pending';
}

const emailClaimSchema = new Schema<EmailClaimDoc>(
  {
    emailNormalized: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, required: true },
    kind: { type: String, required: true }
  },
  { timestamps: true }
);
emailClaimSchema.index({ emailNormalized: 1 }, { unique: true });
emailClaimSchema.index({ userId: 1, kind: 1 });

export const EmailClaim = globalModel<EmailClaimDoc>('EmailClaim', emailClaimSchema);
