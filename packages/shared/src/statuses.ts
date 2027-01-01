/** Status enums shared by the API, web and future native app (plan sections 6, 14, 18, 19, 21). */

export const CompanyStatus = {
  Draft: 'draft',
  Active: 'active',
  Suspended: 'suspended',
  Deactivated: 'deactivated'
} as const;
export type CompanyStatus = (typeof CompanyStatus)[keyof typeof CompanyStatus];

export const UserStatus = {
  Invited: 'invited',
  Active: 'active',
  Suspended: 'suspended',
  Deactivated: 'deactivated'
} as const;
export type UserStatus = (typeof UserStatus)[keyof typeof UserStatus];

export const Realm = {
  Platform: 'platform',
  Company: 'company'
} as const;
export type Realm = (typeof Realm)[keyof typeof Realm];

export const ServiceStatus = {
  Draft: 'draft',
  PendingAssignment: 'pending_assignment',
  Assigned: 'assigned',
  Accepted: 'accepted',
  EnRoute: 'en_route',
  Arrived: 'arrived',
  InProgress: 'in_progress',
  PendingReview: 'pending_review',
  Completed: 'completed',
  Cancelled: 'cancelled'
} as const;
export type ServiceStatus = (typeof ServiceStatus)[keyof typeof ServiceStatus];

export const PaymentStatus = {
  Unpaid: 'unpaid',
  PartiallyPaid: 'partially_paid',
  Paid: 'paid',
  Refunded: 'refunded'
} as const;
export type PaymentStatus = (typeof PaymentStatus)[keyof typeof PaymentStatus];

export const AssignmentState = {
  Offered: 'offered',
  Accepted: 'accepted',
  Rejected: 'rejected',
  Expired: 'expired',
  Cancelled: 'cancelled',
  Completed: 'completed'
} as const;
export type AssignmentState = (typeof AssignmentState)[keyof typeof AssignmentState];

export const SettlementStatus = {
  Draft: 'draft',
  PendingApproval: 'pending_approval',
  Approved: 'approved',
  Posted: 'posted',
  Rejected: 'rejected',
  Cancelled: 'cancelled',
  Voided: 'voided'
} as const;
export type SettlementStatus = (typeof SettlementStatus)[keyof typeof SettlementStatus];

export const OpenItemStatus = {
  Open: 'open',
  Settled: 'settled',
  Cancelled: 'cancelled'
} as const;
export type OpenItemStatus = (typeof OpenItemStatus)[keyof typeof OpenItemStatus];

export const TipStatus = {
  Retained: 'retained',
  Payable: 'payable',
  Paid: 'paid',
  Voided: 'voided'
} as const;
export type TipStatus = (typeof TipStatus)[keyof typeof TipStatus];

export const TipCustody = {
  DriverRetained: 'driver_retained',
  CompanyHeld: 'company_held'
} as const;
export type TipCustody = (typeof TipCustody)[keyof typeof TipCustody];

export const ApprovalStatus = {
  Pending: 'pending',
  Approved: 'approved',
  Rejected: 'rejected',
  Cancelled: 'cancelled',
  Expired: 'expired'
} as const;
export type ApprovalStatus = (typeof ApprovalStatus)[keyof typeof ApprovalStatus];

export const PeriodStatus = {
  Open: 'open',
  Locked: 'locked'
} as const;
export type PeriodStatus = (typeof PeriodStatus)[keyof typeof PeriodStatus];

export const JobStatus = {
  Queued: 'queued',
  Running: 'running',
  Succeeded: 'succeeded',
  Failed: 'failed',
  Dead: 'dead'
} as const;
export type JobStatus = (typeof JobStatus)[keyof typeof JobStatus];

export const OutboxStatus = {
  Pending: 'pending',
  Dispatched: 'dispatched',
  Dead: 'dead'
} as const;
export type OutboxStatus = (typeof OutboxStatus)[keyof typeof OutboxStatus];

export const ExpenseStatus = {
  Draft: 'draft',
  Submitted: 'submitted',
  Approved: 'approved',
  Rejected: 'rejected',
  Posted: 'posted',
  Voided: 'voided'
} as const;
export type ExpenseStatus = (typeof ExpenseStatus)[keyof typeof ExpenseStatus];

export const EmploymentStatus = {
  Active: 'active',
  Suspended: 'suspended',
  Inactive: 'inactive',
  Terminated: 'terminated'
} as const;
export type EmploymentStatus = (typeof EmploymentStatus)[keyof typeof EmploymentStatus];

/** Driver operational status shown on the dashboard/map (plan section 21). */
export const OperationalStatus = {
  OffDuty: 'off_duty',
  LoggedIn: 'logged_in',
  CheckedIn: 'checked_in',
  Available: 'available',
  Assigned: 'assigned',
  EnRoute: 'en_route',
  Arrived: 'arrived',
  Busy: 'busy',
  OnBreak: 'on_break',
  Offline: 'offline',
  LocationStale: 'location_stale'
} as const;
export type OperationalStatus = (typeof OperationalStatus)[keyof typeof OperationalStatus];
