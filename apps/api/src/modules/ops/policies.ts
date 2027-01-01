/** Company policies that plan section 28 leaves configurable. Defaults are conservative and documented. */
export interface CompanyPolicies {
  taxMode: 'none' | 'exclusive';
  taxRateBps: number;
  recogniseOn: 'verified_completion' | 'driver_completion';
  creditCustomers: boolean;
  enforceCreditLimit: boolean;
  duplicatePaymentWindowMinutes: number;
  offerTimeoutMinutes: number;
  /** Whether a driver whose phone cannot receive alerts may still be assigned. */
  driverAlertPolicy: 'warn' | 'block';
  freshnessSeconds: number;
  offlineAfterSeconds: number;
  requireAttendance: boolean;
  requireSelfie: boolean;
  requireGps: boolean;
  graceMinutes: number;
  locationRetentionDays: number;
  partnerBasisPoints: number;
  partnerBasis: 'operating_profit';
  defaultMaxLiveServices: number;
  maxGpsAccuracyMeters: number;
  defaultTipCustody: 'driver_retained' | 'company_held';
  defaultWorkingDays: number[];
  checkInOpensMinutesBefore: number;
  missingCheckoutAfterMinutes: number;
  autoCloseAfterMinutes: number;
}

export const POLICY_DEFAULTS: CompanyPolicies = {
  taxMode: 'none',
  taxRateBps: 0,
  recogniseOn: 'verified_completion',
  creditCustomers: true,
  enforceCreditLimit: false,
  duplicatePaymentWindowMinutes: 10,
  offerTimeoutMinutes: 5,
  driverAlertPolicy: 'warn',
  freshnessSeconds: 120,
  offlineAfterSeconds: 180,
  requireAttendance: true,
  requireSelfie: true,
  requireGps: false,
  graceMinutes: 10,
  locationRetentionDays: 30,
  partnerBasisPoints: 200,
  partnerBasis: 'operating_profit',
  defaultMaxLiveServices: 1,
  maxGpsAccuracyMeters: 100,
  defaultTipCustody: 'driver_retained',
  defaultWorkingDays: [0, 1, 2, 3, 4],
  checkInOpensMinutesBefore: 60,
  missingCheckoutAfterMinutes: 30,
  autoCloseAfterMinutes: 240
};

function workingDays(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [...POLICY_DEFAULTS.defaultWorkingDays];
  const days = [...new Set(raw.map(value => Math.trunc(Number(value))).filter(value => value >= 0 && value <= 6))].sort((a, b) => a - b);
  return days.length ? days : [...POLICY_DEFAULTS.defaultWorkingDays];
}

export function readPolicies(raw: unknown): CompanyPolicies {
  const source = raw && typeof raw === 'object' ? (raw as Partial<CompanyPolicies>) : {};
  return {
    ...POLICY_DEFAULTS,
    ...source,
    taxMode: source.taxMode === 'exclusive' ? 'exclusive' : 'none',
    recogniseOn: source.recogniseOn === 'driver_completion' ? 'driver_completion' : 'verified_completion',
    partnerBasis: 'operating_profit',
    offerTimeoutMinutes: Math.min(60, Math.max(1, Math.trunc(Number(source.offerTimeoutMinutes ?? POLICY_DEFAULTS.offerTimeoutMinutes)) || POLICY_DEFAULTS.offerTimeoutMinutes)),
    driverAlertPolicy: source.driverAlertPolicy === 'block' ? 'block' : 'warn',
    taxRateBps: source.taxMode === 'exclusive' ? Number(source.taxRateBps ?? 0) : 0,
    defaultMaxLiveServices: Math.max(1, Math.trunc(Number(source.defaultMaxLiveServices ?? POLICY_DEFAULTS.defaultMaxLiveServices)) || 1),
    maxGpsAccuracyMeters: Math.max(1, Math.trunc(Number(source.maxGpsAccuracyMeters ?? POLICY_DEFAULTS.maxGpsAccuracyMeters)) || 100),
    defaultTipCustody: source.defaultTipCustody === 'company_held' ? 'company_held' : 'driver_retained',
    defaultWorkingDays: workingDays(source.defaultWorkingDays),
    checkInOpensMinutesBefore: Math.max(0, Math.trunc(Number(source.checkInOpensMinutesBefore ?? POLICY_DEFAULTS.checkInOpensMinutesBefore))),
    missingCheckoutAfterMinutes: Math.max(1, Math.trunc(Number(source.missingCheckoutAfterMinutes ?? POLICY_DEFAULTS.missingCheckoutAfterMinutes)) || 30),
    autoCloseAfterMinutes: Math.max(1, Math.trunc(Number(source.autoCloseAfterMinutes ?? POLICY_DEFAULTS.autoCloseAfterMinutes)) || 240),
    requireSelfie: source.requireSelfie !== false
  };
}
