/** Company policies that plan section 28 leaves configurable. Defaults are conservative and documented. */
export interface CompanyPolicies {
  taxMode: 'none' | 'exclusive';
  taxRateBps: number;
  recogniseOn: 'verified_completion' | 'driver_completion';
  creditCustomers: boolean;
  enforceCreditLimit: boolean;
  duplicatePaymentWindowMinutes: number;
  offerTimeoutMinutes: number;
  freshnessSeconds: number;
  offlineAfterSeconds: number;
  requireAttendance: boolean;
  requireSelfie: boolean;
  requireGps: boolean;
  graceMinutes: number;
  locationRetentionDays: number;
  partnerBasisPoints: number;
  partnerBasis: 'operating_profit';
}

export const POLICY_DEFAULTS: CompanyPolicies = {
  taxMode: 'none',
  taxRateBps: 0,
  recogniseOn: 'verified_completion',
  creditCustomers: true,
  enforceCreditLimit: false,
  duplicatePaymentWindowMinutes: 10,
  offerTimeoutMinutes: 5,
  freshnessSeconds: 120,
  offlineAfterSeconds: 180,
  requireAttendance: true,
  requireSelfie: false,
  requireGps: false,
  graceMinutes: 10,
  locationRetentionDays: 30,
  partnerBasisPoints: 200,
  partnerBasis: 'operating_profit'
};

export function readPolicies(raw: unknown): CompanyPolicies {
  const source = raw && typeof raw === 'object' ? (raw as Partial<CompanyPolicies>) : {};
  return {
    ...POLICY_DEFAULTS,
    ...source,
    taxMode: source.taxMode === 'exclusive' ? 'exclusive' : 'none',
    recogniseOn: source.recogniseOn === 'driver_completion' ? 'driver_completion' : 'verified_completion',
    partnerBasis: 'operating_profit',
    taxRateBps: source.taxMode === 'exclusive' ? Number(source.taxRateBps ?? 0) : 0
  };
}
