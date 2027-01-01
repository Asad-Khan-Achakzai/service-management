/**
 * Notification catalog, visibility rules, destinations and driver alert readiness.
 *
 * The API enforces these rules. Web and mobile import the same functions, so inbox
 * visibility, push eligibility and unread counts cannot drift between clients.
 */

export const NOTIFICATION_CATEGORIES = [
  'dispatch',
  'service',
  'attendance',
  'expense',
  'fleet',
  'document',
  'approval',
  'account',
  'announcement'
] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

export const NOTIFICATION_CATEGORY_LABELS: Record<NotificationCategory, string> = {
  dispatch: 'Dispatch and offers',
  service: 'Services',
  attendance: 'Attendance and leave',
  expense: 'Expenses',
  fleet: 'Fleet',
  document: 'Document expiry',
  approval: 'Approvals and support',
  account: 'Account security',
  announcement: 'Announcements'
};

export type NotificationPriority = 'normal' | 'high' | 'urgent';

export interface NotificationTypeMeta {
  readonly category: NotificationCategory;
  readonly priority: NotificationPriority;
  /** Sent as an ordinary push. False for in-app-only types and for offers, which use the urgent alert. */
  readonly push: boolean;
  /** Always visible in the inbox, whatever the category preference says. */
  readonly required?: boolean;
  /** Ordinary push that is not held during quiet hours. */
  readonly ignoresQuietHours?: boolean;
  /** Minutes after creation when an unsent push stops being useful. */
  readonly pushTtlMinutes: number;
}

const DAY = 24 * 60;

export const NOTIFICATION_TYPES = {
  'dispatch.offered': { category: 'dispatch', priority: 'urgent', push: false, required: true, ignoresQuietHours: true, pushTtlMinutes: 5 },
  'dispatch.unreachable': { category: 'dispatch', priority: 'high', push: true, pushTtlMinutes: 30, ignoresQuietHours: true },
  'dispatch.no_response': { category: 'dispatch', priority: 'high', push: true, pushTtlMinutes: 15, ignoresQuietHours: true },
  'dispatch.accepted': { category: 'dispatch', priority: 'normal', push: false, pushTtlMinutes: DAY },
  'dispatch.rejected': { category: 'dispatch', priority: 'high', push: true, pushTtlMinutes: 4 * 60, ignoresQuietHours: true },
  'dispatch.expired': { category: 'dispatch', priority: 'high', push: true, pushTtlMinutes: 4 * 60, ignoresQuietHours: true },
  'service.assignment_changed': { category: 'dispatch', priority: 'high', push: true, required: true, ignoresQuietHours: true, pushTtlMinutes: 12 * 60 },
  'service.cancelled': { category: 'service', priority: 'high', push: true, required: true, ignoresQuietHours: true, pushTtlMinutes: 12 * 60 },
  'service.review_required': { category: 'service', priority: 'high', push: true, pushTtlMinutes: DAY },
  'service.completed': { category: 'service', priority: 'normal', push: false, pushTtlMinutes: DAY },
  'service.verified': { category: 'service', priority: 'normal', push: false, pushTtlMinutes: DAY },
  'service.returned': { category: 'service', priority: 'high', push: true, pushTtlMinutes: DAY },
  'attendance.missing_checkout': { category: 'attendance', priority: 'high', push: true, pushTtlMinutes: 12 * 60 },
  'attendance.closed': { category: 'attendance', priority: 'high', push: true, pushTtlMinutes: DAY },
  'attendance.correction_requested': { category: 'attendance', priority: 'high', push: true, pushTtlMinutes: DAY },
  'attendance.correction_decided': { category: 'attendance', priority: 'normal', push: true, pushTtlMinutes: DAY },
  'attendance.exception_requested': { category: 'attendance', priority: 'high', push: true, pushTtlMinutes: 12 * 60 },
  'attendance.exception_decided': { category: 'attendance', priority: 'high', push: true, pushTtlMinutes: 12 * 60 },
  'leave.requested': { category: 'attendance', priority: 'normal', push: true, pushTtlMinutes: DAY },
  'leave.decided': { category: 'attendance', priority: 'normal', push: true, pushTtlMinutes: DAY },
  'shift.assigned': { category: 'attendance', priority: 'normal', push: true, pushTtlMinutes: DAY },
  'authorization.changed': { category: 'attendance', priority: 'normal', push: true, pushTtlMinutes: DAY },
  'expense.submitted': { category: 'expense', priority: 'normal', push: true, pushTtlMinutes: DAY },
  'expense.approved': { category: 'expense', priority: 'normal', push: true, pushTtlMinutes: DAY },
  'expense.ready_to_post': { category: 'expense', priority: 'normal', push: false, pushTtlMinutes: DAY },
  'vehicle.assigned': { category: 'fleet', priority: 'normal', push: true, pushTtlMinutes: DAY },
  'vehicle.incident': { category: 'fleet', priority: 'high', push: true, pushTtlMinutes: DAY },
  'document.expiring': { category: 'document', priority: 'normal', push: true, pushTtlMinutes: DAY },
  'approval.requested': { category: 'approval', priority: 'high', push: true, pushTtlMinutes: DAY },
  'approval.decided': { category: 'approval', priority: 'normal', push: true, pushTtlMinutes: DAY },
  'support.requested': { category: 'approval', priority: 'high', push: true, pushTtlMinutes: DAY },
  'access.manager_created': { category: 'account', priority: 'high', push: true, required: true, ignoresQuietHours: true, pushTtlMinutes: DAY },
  'access.sensitive_grant': { category: 'account', priority: 'high', push: true, required: true, ignoresQuietHours: true, pushTtlMinutes: DAY },
  'account.security': { category: 'account', priority: 'high', push: true, required: true, ignoresQuietHours: true, pushTtlMinutes: DAY },
  'announcement.published': { category: 'announcement', priority: 'normal', push: true, pushTtlMinutes: DAY }
} as const satisfies Record<string, NotificationTypeMeta>;

export type NotificationType = keyof typeof NOTIFICATION_TYPES;

export function isNotificationType(value: string): value is NotificationType {
  return Object.prototype.hasOwnProperty.call(NOTIFICATION_TYPES, value);
}

/** Unknown types can only come from rows written before the catalog existed. */
export function notificationMeta(type: string): NotificationTypeMeta {
  if (isNotificationType(type)) return NOTIFICATION_TYPES[type];
  return { category: 'account', priority: 'normal', push: false, pushTtlMinutes: DAY };
}

// --- Preferences -----------------------------------------------------------------------

export interface CategoryPreference {
  inApp: boolean;
  push: boolean;
}

export interface NotificationPreferences {
  pushEnabled: boolean;
  categories: Record<NotificationCategory, CategoryPreference>;
  quietHours: { enabled: boolean; startMinutes: number; endMinutes: number };
  /** IANA zone, or null to follow the company timezone. */
  timezone: string | null;
}

export function defaultPreferences(): NotificationPreferences {
  return {
    pushEnabled: true,
    categories: Object.fromEntries(
      NOTIFICATION_CATEGORIES.map(category => [category, { inApp: true, push: true }])
    ) as Record<NotificationCategory, CategoryPreference>,
    quietHours: { enabled: false, startMinutes: 22 * 60, endMinutes: 7 * 60 },
    timezone: null
  };
}

export function mergePreferences(stored: unknown): NotificationPreferences {
  const base = defaultPreferences();
  if (!stored || typeof stored !== 'object') return base;
  const source = stored as Partial<NotificationPreferences>;
  for (const category of NOTIFICATION_CATEGORIES) {
    const row = source.categories?.[category];
    if (!row) continue;
    base.categories[category] = { inApp: row.inApp !== false, push: row.push !== false };
  }
  return {
    pushEnabled: source.pushEnabled !== false,
    categories: base.categories,
    quietHours: {
      enabled: source.quietHours?.enabled === true,
      startMinutes: minutesOr(source.quietHours?.startMinutes, base.quietHours.startMinutes),
      endMinutes: minutesOr(source.quietHours?.endMinutes, base.quietHours.endMinutes)
    },
    timezone: typeof source.timezone === 'string' && source.timezone ? source.timezone : null
  };
}

function minutesOr(value: unknown, fallback: number): number {
  const n = Number(value);
  return value != null && Number.isInteger(n) && n >= 0 && n < DAY ? n : fallback;
}

/** Whether a notification appears in the inbox and counts as unread. */
export function isVisibleInApp(type: string, prefs: NotificationPreferences): boolean {
  const meta = notificationMeta(type);
  return meta.required === true || prefs.categories[meta.category].inApp;
}

export type PushDecision =
  | { action: 'send' }
  | { action: 'hold'; until: Date }
  | { action: 'skip'; reason: 'in_app_only' | 'push_disabled' | 'category_disabled' };

export function pushDecision(type: string, prefs: NotificationPreferences, now: Date, companyTimezone: string): PushDecision {
  const meta = notificationMeta(type);
  if (!meta.push) return { action: 'skip', reason: 'in_app_only' };
  if (!prefs.pushEnabled) return { action: 'skip', reason: 'push_disabled' };
  if (!prefs.categories[meta.category].push) return { action: 'skip', reason: 'category_disabled' };
  if (meta.ignoresQuietHours) return { action: 'send' };
  const until = quietHoursEnd(prefs, now, companyTimezone);
  return until ? { action: 'hold', until } : { action: 'send' };
}

function minuteOfDay(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at);
  const get = (type: string) => Number(parts.find(part => part.type === type)?.value ?? 0);
  return get('hour') * 60 + get('minute');
}

/** When quiet hours are active at `now`, the instant they end. Otherwise null. */
export function quietHoursEnd(prefs: NotificationPreferences, now: Date, companyTimezone: string): Date | null {
  const { enabled, startMinutes, endMinutes } = prefs.quietHours;
  if (!enabled || startMinutes === endMinutes) return null;
  const timeZone = prefs.timezone ?? companyTimezone;
  const quietAt = (at: Date) => {
    const minute = minuteOfDay(at, timeZone);
    return startMinutes < endMinutes ? minute >= startMinutes && minute < endMinutes : minute >= startMinutes || minute < endMinutes;
  };
  if (!quietAt(now)) return null;
  // Walk forward by minute from a coarse estimate so a clock change inside the window stays correct.
  const remaining = (endMinutes - minuteOfDay(now, timeZone) + DAY) % DAY;
  const base = Math.floor(now.getTime() / 60_000) * 60_000;
  for (let offset = Math.max(1, remaining - 120); offset <= remaining + 120; offset += 1) {
    const at = new Date(base + offset * 60_000);
    if (!quietAt(at)) return at;
  }
  return new Date(base + remaining * 60_000);
}

// --- Destinations ----------------------------------------------------------------------

export const DESTINATION_KINDS = [
  'service',
  'driver_job',
  'driver_home',
  'offer',
  'dispatch',
  'attendance_session',
  'attendance_approvals',
  'my_attendance',
  'my_leave',
  'expense',
  'vehicle',
  'people',
  'my_documents',
  'admin_users',
  'admin_roles',
  'admin_approvals',
  'admin_support',
  'inbox'
] as const;
export type DestinationKind = (typeof DESTINATION_KINDS)[number];

export interface NotificationDestination {
  kind: DestinationKind;
  id?: string | null;
}

const OBJECT_ID = /^[a-f0-9]{24}$/i;

/** Only known kinds and well-formed ids become links. Anything else falls back to the inbox. */
export function readDestination(value: unknown): NotificationDestination {
  if (!value || typeof value !== 'object') return { kind: 'inbox' };
  const source = value as { kind?: unknown; id?: unknown };
  if (!DESTINATION_KINDS.includes(source.kind as DestinationKind)) return { kind: 'inbox' };
  const id = typeof source.id === 'string' && OBJECT_ID.test(source.id) ? source.id : null;
  return { kind: source.kind as DestinationKind, id };
}

export function webPath(value: unknown): string {
  const { kind, id } = readDestination(value);
  const open = (path: string) => (id ? `${path}${path.includes('?') ? '&' : '?'}open=${id}` : path);
  switch (kind) {
    case 'service':
      return open('/services');
    case 'dispatch':
      return open('/dispatch');
    case 'driver_job':
      return open('/driver');
    // The id is an assignment, and the driver page lists every open offer itself.
    case 'offer':
    case 'driver_home':
    case 'my_attendance':
    case 'my_leave':
      return '/driver';
    case 'attendance_session':
      return open('/attendance');
    case 'attendance_approvals':
      return '/attendance?tab=approvals';
    case 'expense':
      return open('/expenses');
    case 'vehicle':
      return open('/fleet');
    case 'people':
      return open('/people');
    case 'admin_users':
      return '/admin/users';
    case 'admin_roles':
      return '/admin/roles';
    case 'admin_approvals':
      return '/admin/approvals';
    case 'admin_support':
      return '/admin/support';
    default:
      return '/admin/notifications';
  }
}

/** Mobile route, or null when the record has no mobile screen and the inbox item is shown instead. */
export function mobilePath(value: unknown): string | null {
  const { kind, id } = readDestination(value);
  switch (kind) {
    case 'offer':
      return id ? `/offer/${id}` : '/';
    case 'driver_job':
      return id ? `/job/${id}` : '/';
    case 'driver_home':
      return '/';
    case 'service':
    case 'dispatch':
      return id ? `/service/${id}` : '/';
    case 'attendance_session':
      return id ? `/attendance/${id}` : '/attendance';
    case 'attendance_approvals':
      return '/attendance-approvals';
    case 'my_attendance':
      return '/attendance-history';
    case 'my_leave':
      return '/leave';
    case 'expense':
      return '/expenses';
    case 'admin_approvals':
      return '/approvals';
    default:
      return null;
  }
}

// --- Incoming service alert -------------------------------------------------------------

export const REJECT_REASONS = ['Too far', 'Vehicle problem', 'On another job', 'Unwell', 'Other'] as const;

/** Seconds after the offer when the alert is repeated, for a five-minute offer. */
const ALERT_STEPS_SECONDS = [0, 30, 60, 90, 120, 180, 240];
const ALERT_END_MARGIN_SECONDS = 15;

/** Repeat schedule for an offer of any length: dense in the first two minutes, then spread out. */
export function offerAlertSchedule(durationSeconds: number): number[] {
  const last = Math.max(0, durationSeconds - ALERT_END_MARGIN_SECONDS);
  const steps = ALERT_STEPS_SECONDS.filter(step => step <= last);
  for (let next = 300; next <= last && steps.length < 20; next += 120) steps.push(next);
  return steps;
}

export type AlertReadiness = 'ready' | 'limited' | 'stale' | 'unavailable';

export interface PushCapabilities {
  notifications: 'granted' | 'denied' | 'undetermined';
  /** Android channel state, or iOS alert setting. `blocked` means nothing can appear. */
  incomingChannel?: 'ok' | 'silent' | 'blocked' | 'unknown';
  /** Android 14 and later. `not_applicable` elsewhere. */
  fullScreen?: 'granted' | 'denied' | 'not_applicable';
  /** iOS. `not_applicable` on Android. */
  timeSensitive?: 'enabled' | 'disabled' | 'not_applicable' | 'unknown';
}

export interface ReadinessDevice {
  platform: 'ios' | 'android';
  capabilities: PushCapabilities;
  /** The driver confirmed seeing and hearing the setup test on this phone. */
  testConfirmedAt: Date | string | null;
  /** Latest evidence that this phone is alive: app opened, or it reported receiving an alert. */
  lastEvidenceAt: Date | string | null;
}

export const READINESS_STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

export const READINESS_REASONS = {
  no_login: 'The driver has no login',
  no_device: 'No phone is registered for alerts',
  notifications_denied: 'Notifications are turned off on the phone',
  channel_blocked: 'Incoming service alerts are turned off on the phone',
  setup_incomplete: 'The driver has not completed the alert test',
  not_seen_recently: 'The phone has not been seen for more than 7 days',
  channel_silent: 'The alert sound is turned off on the phone',
  full_screen_denied: 'Full-screen alerts are not allowed',
  time_sensitive_off: 'Time Sensitive notifications are turned off'
} as const;
export type ReadinessReason = keyof typeof READINESS_REASONS;

export interface ReadinessResult {
  state: AlertReadiness;
  reasons: ReadinessReason[];
}

const READINESS_RANK: Record<AlertReadiness, number> = { ready: 0, limited: 1, stale: 2, unavailable: 3 };

export function deviceReadiness(device: ReadinessDevice, now: Date): ReadinessResult {
  const caps = device.capabilities;
  const blocking: ReadinessReason[] = [];
  if (caps.notifications !== 'granted') blocking.push('notifications_denied');
  if (caps.incomingChannel === 'blocked') blocking.push('channel_blocked');
  if (!device.testConfirmedAt) blocking.push('setup_incomplete');
  if (blocking.length) return { state: 'unavailable', reasons: blocking };

  const limits: ReadinessReason[] = [];
  if (caps.incomingChannel === 'silent') limits.push('channel_silent');
  if (caps.fullScreen === 'denied') limits.push('full_screen_denied');
  if (caps.timeSensitive === 'disabled') limits.push('time_sensitive_off');
  // Not opening the app is only a sign of doubt. A push can still arrive, so it never blocks.
  const seen = device.lastEvidenceAt ? new Date(device.lastEvidenceAt).getTime() : 0;
  if (now.getTime() - seen > READINESS_STALE_AFTER_MS) return { state: 'stale', reasons: ['not_seen_recently', ...limits] };
  return limits.length ? { state: 'limited', reasons: limits } : { state: 'ready', reasons: [] };
}

/** A driver is as ready as their best phone. */
export function driverReadiness(devices: ReadinessDevice[], now: Date): ReadinessResult {
  if (!devices.length) return { state: 'unavailable', reasons: ['no_device'] };
  return devices
    .map(device => deviceReadiness(device, now))
    .reduce((best, next) => (READINESS_RANK[next.state] < READINESS_RANK[best.state] ? next : best));
}
