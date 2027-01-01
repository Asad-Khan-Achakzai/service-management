import { assertMinor, isBalanced, type Direction, type Minor } from './money';
import { OperationalStatus, ServiceStatus } from './statuses';

/**
 * Pure business rules shared by the API and a future native app (plan sections 6, 17, 18, 21).
 * Amounts are integer minor units. Nothing here reads a database.
 */

export const ACCOUNT = {
  cash: '1000',
  bank: '1010',
  receivable: '1100',
  driverClearing: '1110',
  advances: '1120',
  vehicles: '1500',
  equipment: '1510',
  deposits: '2000',
  commissionPayable: '2100',
  salariesPayable: '2110',
  tipsPayable: '2120',
  reimbursements: '2130',
  accountsPayable: '2200',
  partnerPayable: '2300',
  ownerEquity: '3000',
  openingEquity: '3100',
  drawings: '3200',
  retained: '3300',
  partnerDistribution: '3400',
  revenue: '4000',
  refunds: '4100',
  otherIncome: '4900',
  commissionExpense: '5000',
  salaries: '5100',
  fuel: '5200',
  vehicleMaintenance: '5300',
  vehicleRepairs: '5400',
  rent: '5500',
  utilities: '5600',
  mobile: '5700',
  materials: '5800',
  smallEquipment: '5900',
  badDebt: '5910',
  cashShortage: '5920',
  otherExpense: '5990'
} as const;

export type AccountCode = (typeof ACCOUNT)[keyof typeof ACCOUNT];

export interface SystemAccount {
  code: AccountCode;
  name: string;
  type: 'asset' | 'liability' | 'equity' | 'income' | 'expense';
  isMoneyAccount?: boolean;
}

/** Seeded chart. VAT, inventory and cost of goods are omitted until those policies are confirmed. */
export const SYSTEM_ACCOUNTS: readonly SystemAccount[] = [
  { code: ACCOUNT.cash, name: 'Cash in Hand', type: 'asset', isMoneyAccount: true },
  { code: ACCOUNT.bank, name: 'Bank', type: 'asset', isMoneyAccount: true },
  { code: ACCOUNT.receivable, name: 'Accounts Receivable', type: 'asset' },
  { code: ACCOUNT.driverClearing, name: 'Driver Collections Clearing', type: 'asset' },
  { code: ACCOUNT.advances, name: 'Employee Advances', type: 'asset' },
  { code: ACCOUNT.vehicles, name: 'Vehicles', type: 'asset' },
  { code: ACCOUNT.equipment, name: 'Equipment', type: 'asset' },
  { code: ACCOUNT.deposits, name: 'Customer Deposits', type: 'liability' },
  { code: ACCOUNT.commissionPayable, name: 'Driver Commission Payable', type: 'liability' },
  { code: ACCOUNT.salariesPayable, name: 'Salaries Payable', type: 'liability' },
  { code: ACCOUNT.tipsPayable, name: 'Tips Payable', type: 'liability' },
  { code: ACCOUNT.reimbursements, name: 'Driver Reimbursements Payable', type: 'liability' },
  { code: ACCOUNT.accountsPayable, name: 'Accounts Payable', type: 'liability' },
  { code: ACCOUNT.partnerPayable, name: 'Partner Payable', type: 'liability' },
  { code: ACCOUNT.ownerEquity, name: 'Owner Equity', type: 'equity' },
  { code: ACCOUNT.openingEquity, name: 'Opening Balance Equity', type: 'equity' },
  { code: ACCOUNT.drawings, name: 'Owner Drawings', type: 'equity' },
  { code: ACCOUNT.retained, name: 'Retained Earnings', type: 'equity' },
  { code: ACCOUNT.partnerDistribution, name: 'Partner Profit Distribution', type: 'equity' },
  { code: ACCOUNT.revenue, name: 'Service Revenue', type: 'income' },
  { code: ACCOUNT.refunds, name: 'Refunds and Allowances', type: 'income' },
  { code: ACCOUNT.otherIncome, name: 'Other Income', type: 'income' },
  { code: ACCOUNT.commissionExpense, name: 'Driver Commission', type: 'expense' },
  { code: ACCOUNT.salaries, name: 'Salaries', type: 'expense' },
  { code: ACCOUNT.fuel, name: 'Fuel', type: 'expense' },
  { code: ACCOUNT.vehicleMaintenance, name: 'Vehicle Maintenance', type: 'expense' },
  { code: ACCOUNT.vehicleRepairs, name: 'Vehicle Repairs', type: 'expense' },
  { code: ACCOUNT.rent, name: 'Office Rent', type: 'expense' },
  { code: ACCOUNT.utilities, name: 'Utilities', type: 'expense' },
  { code: ACCOUNT.mobile, name: 'Mobile and Internet', type: 'expense' },
  { code: ACCOUNT.materials, name: 'Service Materials', type: 'expense' },
  { code: ACCOUNT.smallEquipment, name: 'Small Equipment', type: 'expense' },
  { code: ACCOUNT.badDebt, name: 'Bad Debt', type: 'expense' },
  { code: ACCOUNT.cashShortage, name: 'Cash Shortage', type: 'expense' },
  { code: ACCOUNT.otherExpense, name: 'Other Expense', type: 'expense' }
];

const NEXT: Record<string, readonly string[]> = {
  [ServiceStatus.Draft]: [ServiceStatus.PendingAssignment, ServiceStatus.Cancelled],
  [ServiceStatus.PendingAssignment]: [ServiceStatus.Assigned, ServiceStatus.Cancelled],
  [ServiceStatus.Assigned]: [ServiceStatus.Accepted, ServiceStatus.PendingAssignment, ServiceStatus.Cancelled],
  [ServiceStatus.Accepted]: [ServiceStatus.EnRoute, ServiceStatus.Cancelled],
  [ServiceStatus.EnRoute]: [ServiceStatus.Arrived, ServiceStatus.Cancelled],
  [ServiceStatus.Arrived]: [ServiceStatus.InProgress, ServiceStatus.Cancelled],
  [ServiceStatus.InProgress]: [ServiceStatus.PendingReview, ServiceStatus.Completed, ServiceStatus.Cancelled],
  [ServiceStatus.PendingReview]: [ServiceStatus.Completed, ServiceStatus.InProgress],
  [ServiceStatus.Completed]: [],
  [ServiceStatus.Cancelled]: []
};

export function canTransition(from: string, to: string): boolean {
  return (NEXT[from] ?? []).includes(to);
}

export const MAX_CUSTOM_FIELDS = 25;

export type PricingMethod = 'flat' | 'per_km' | 'callout_plus_distance';

export interface PriceLine {
  label: string;
  amountMinor: Minor;
}

export interface PriceQuote {
  lines: PriceLine[];
  grossMinor: Minor;
  discountMinor: Minor;
  taxMinor: Minor;
  netMinor: Minor;
}

export function priceService(input: {
  method: PricingMethod;
  defaultChargeMinor: number;
  perKmMinor?: number;
  distanceKm?: number;
  extras?: readonly { label: string; amountMinor: number }[];
  discountMinor?: number;
  /** Basis points. Zero until a company turns a confirmed tax mode on. */
  taxRateBps?: number;
}): PriceQuote {
  const baseRate = assertMinor(input.defaultChargeMinor, 'defaultCharge');
  const perKm = assertMinor(input.perKmMinor ?? 0, 'perKm');
  const distance = input.distanceKm ?? 0;
  if (distance < 0) throw new RangeError('distance cannot be negative');
  let base = baseRate;
  if (input.method === 'per_km') base = Math.round(distance * perKm);
  if (input.method === 'callout_plus_distance') base = baseRate + Math.round(distance * perKm);
  assertMinor(base, 'base');
  const extras = (input.extras ?? []).map(extra => ({
    label: extra.label,
    amountMinor: assertMinor(extra.amountMinor, extra.label)
  }));
  const gross = base + extras.reduce((sum, line) => sum + line.amountMinor, 0);
  const discount = assertMinor(input.discountMinor ?? 0, 'discount');
  if (discount > gross) throw new RangeError('discount cannot exceed the gross charge');
  const taxable = gross - discount;
  const tax = Math.round((taxable * (input.taxRateBps ?? 0)) / 10000);
  const lines: PriceLine[] = [{ label: 'Service', amountMinor: base }, ...extras];
  return { lines, grossMinor: gross, discountMinor: discount, taxMinor: tax, netMinor: taxable + tax };
}

export function commissionMinor(type: string, netMinor: number, basisPoints: number, fixedMinor: number): Minor {
  const net = assertMinor(netMinor, 'net');
  const fixed = assertMinor(fixedMinor, 'fixed');
  if (basisPoints < 0 || basisPoints > 10000) throw new RangeError('basis points must be between 0 and 10000');
  if (type === 'per_service_fixed') return fixed;
  if (type === 'percentage' || type === 'percentage_after_deductions' || type === 'salary_plus_commission') {
    return Math.floor((net * basisPoints) / 10000);
  }
  return 0;
}

/** Operating profit for a partner base. Distribution and capital accounts are excluded by the caller. */
export function partnerAmount(profitMinor: number, carriedLossMinor: number, basisPoints: number): { baseMinor: Minor; amountMinor: Minor; carriedForwardMinor: Minor } {
  const profit = assertMinor(profitMinor, 'profit');
  const carried = assertMinor(carriedLossMinor, 'carriedLoss');
  if (basisPoints < 0 || basisPoints > 10000) throw new RangeError('basis points must be between 0 and 10000');
  if (profit <= 0) {
    return { baseMinor: 0, amountMinor: 0, carriedForwardMinor: carried + Math.abs(profit) };
  }
  const base = Math.max(0, profit - carried);
  const amount = Math.floor((base * basisPoints) / 10000);
  return { baseMinor: base, amountMinor: amount, carriedForwardMinor: Math.max(0, carried - profit) };
}

export function haversineKm(from: { lat: number; lng: number }, to: { lat: number; lng: number }): number {
  const radius = 6371;
  const dLat = ((to.lat - from.lat) * Math.PI) / 180;
  const dLng = ((to.lng - from.lng) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((from.lat * Math.PI) / 180) * Math.cos((to.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * radius * Math.asin(Math.min(1, Math.sqrt(a)));
}

export interface RankCandidate {
  id: string;
  hardOk: boolean;
  hardReason?: string;
  distanceKm: number;
  distanceUnknown?: boolean;
  assignedToday: number;
  assignmentsInWindow: number;
  minutesSinceAssigned: number;
  liveServices: number;
}

export interface RankedDriver {
  id: string;
  eligible: boolean;
  excludedReason?: string;
  score: number;
  explanation: string;
  components: Record<string, { raw: number; normalised: number; contribution: number }>;
}

const DEFAULT_WEIGHTS = { distance: 0.4, today: 0.2, fairness: 0.15, idle: 0.15, workload: 0.1 };

function normalise(values: number[], index: number, invert: boolean): number {
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (max === min) return 0;
  const unit = (values[index]! - min) / (max - min);
  return invert ? 1 - unit : unit;
}

/** Lower score is a better recommendation. Ineligible drivers are listed with a reason and are not scored. */
export function rankDrivers(candidates: readonly RankCandidate[], weights = DEFAULT_WEIGHTS): RankedDriver[] {
  const eligible = candidates.filter(item => item.hardOk);
  const scored = candidates.map(candidate => {
    if (!candidate.hardOk) {
      return {
        id: candidate.id,
        eligible: false,
        excludedReason: candidate.hardReason ?? 'Not eligible',
        score: Number.POSITIVE_INFINITY,
        explanation: candidate.hardReason ?? 'Not eligible',
        components: {} as RankedDriver['components']
      };
    }
    const index = eligible.findIndex(item => item.id === candidate.id);
    const knownDistance = eligible.filter(item => !item.distanceUnknown);
    const distanceScore = candidate.distanceUnknown || knownDistance.length === 0
      ? 0.5
      : normalise(knownDistance.map(item => item.distanceKm), knownDistance.findIndex(item => item.id === candidate.id), false);
    const components = {
      distance: distanceScore,
      today: normalise(eligible.map(item => item.assignedToday), index, false),
      fairness: normalise(eligible.map(item => item.assignmentsInWindow), index, false),
      idle: normalise(eligible.map(item => item.minutesSinceAssigned), index, true),
      workload: normalise(eligible.map(item => item.liveServices), index, false)
    };
    const score =
      components.distance * weights.distance +
      components.today * weights.today +
      components.fairness * weights.fairness +
      components.idle * weights.idle +
      components.workload * weights.workload;
    const closest = !candidate.distanceUnknown && knownDistance.length > 0 && candidate.distanceKm <= Math.min(...knownDistance.map(item => item.distanceKm));
    const distanceCopy = candidate.distanceUnknown ? 'location unknown' : `${candidate.distanceKm.toFixed(1)} km away`;
    return {
      id: candidate.id,
      eligible: true,
      score,
      explanation: closest
        ? `Closest of ${eligible.length} available; ${candidate.assignedToday} services today`
        : `${candidate.assignedToday} services today; ${distanceCopy}`,
      components: {
        distance: { raw: candidate.distanceKm, normalised: components.distance, contribution: components.distance * weights.distance },
        today: { raw: candidate.assignedToday, normalised: components.today, contribution: components.today * weights.today },
        fairness: { raw: candidate.assignmentsInWindow, normalised: components.fairness, contribution: components.fairness * weights.fairness },
        idle: { raw: candidate.minutesSinceAssigned, normalised: components.idle, contribution: components.idle * weights.idle },
        workload: { raw: candidate.liveServices, normalised: components.workload, contribution: components.workload * weights.workload }
      }
    };
  });
  return scored.sort((a, b) => Number(b.eligible) - Number(a.eligible) || a.score - b.score || a.id.localeCompare(b.id));
}

export interface PresenceFacts {
  heartbeatAgeSeconds: number | null;
  locationAgeSeconds: number | null;
  sessionActive: boolean;
  checkedIn: boolean;
  onBreak: boolean;
  workState: 'none' | 'assigned' | 'en_route' | 'arrived' | 'busy';
  offlineAfterSeconds: number;
  staleAfterSeconds: number;
}

/** Logged in is never reported as checked in. Stale and offline are derived at read time. */
export function derivePresence(facts: PresenceFacts): (typeof OperationalStatus)[keyof typeof OperationalStatus] {
  if (facts.heartbeatAgeSeconds == null) return OperationalStatus.OffDuty;
  if (facts.heartbeatAgeSeconds > facts.offlineAfterSeconds) return OperationalStatus.Offline;
  if (!facts.checkedIn) return facts.sessionActive ? OperationalStatus.LoggedIn : OperationalStatus.OffDuty;
  if (facts.locationAgeSeconds != null && facts.locationAgeSeconds > facts.staleAfterSeconds) return OperationalStatus.LocationStale;
  if (facts.onBreak) return OperationalStatus.OnBreak;
  if (facts.workState === 'busy') return OperationalStatus.Busy;
  if (facts.workState === 'en_route') return OperationalStatus.EnRoute;
  if (facts.workState === 'arrived') return OperationalStatus.Arrived;
  if (facts.workState === 'assigned') return OperationalStatus.Assigned;
  return OperationalStatus.Available;
}

export function minutesInTimeZone(arrived: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(arrived);
  const hour = Number(parts.find(part => part.type === 'hour')?.value ?? 0);
  const minute = Number(parts.find(part => part.type === 'minute')?.value ?? 0);
  return hour * 60 + minute;
}

export function lateMinutes(shiftStartMinutes: number, arrived: Date, graceMinutes: number, timeZone?: string): number {
  const arrivedMinutes = timeZone ? minutesInTimeZone(arrived, timeZone) : arrived.getHours() * 60 + arrived.getMinutes();
  return Math.max(0, arrivedMinutes - shiftStartMinutes - graceMinutes);
}

export function journalBalances(lines: readonly { direction: Direction; amountMinor: number }[]): boolean {
  return isBalanced(lines);
}
