/** VSP stores money as integer minor units. Display uses 2 fraction digits, matching formatMinor() and web money(). */
export const FRACTION_DIGITS = 2;
const FACTOR = 10 ** FRACTION_DIGITS;

export type MoneyConfig = {
  currency?: string | null;
  locale?: string | null;
};

export function currencyFromWorkspace(workspace: {
  currency?: string | null;
  company?: { currency?: string | null; settings?: { locale?: string | null } | null } | null;
} | null | undefined): MoneyConfig {
  return {
    currency: workspace?.currency ?? workspace?.company?.currency ?? null,
    locale: workspace?.company?.settings?.locale ?? null
  };
}

export function isMinor(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

export function minorToMajor(minor: number): number {
  return minor / FACTOR;
}

export function parseMajorToMinor(input: string): number | null {
  const trimmed = input.trim().replace(/,/g, '');
  if (!trimmed) return null;
  if (!/^-?\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const negative = trimmed.startsWith('-');
  const [whole, fraction = ''] = trimmed.replace('-', '').split('.');
  const minor = Number(whole) * FACTOR + Number((fraction + '00').slice(0, 2));
  if (!Number.isInteger(minor)) return null;
  return negative ? -minor : minor;
}

export function formatMoney(minor: number | null | undefined, config: MoneyConfig = {}): string {
  if (minor == null || minor === ('' as unknown)) return '—';
  if (!isMinor(minor)) return '—';
  const locale = config.locale || 'en';
  const major = minorToMajor(minor);
  let amount: string;
  try {
    amount = new Intl.NumberFormat(locale, {
      minimumFractionDigits: FRACTION_DIGITS,
      maximumFractionDigits: FRACTION_DIGITS
    }).format(major);
  } catch {
    amount = major.toFixed(FRACTION_DIGITS);
  }
  return config.currency ? `${config.currency} ${amount}` : amount;
}

export function amountDueMinor(job: {
  pricing?: { netMinor?: number | null } | null;
  appliedMinor?: number | null;
  depositMinor?: number | null;
}): number {
  const net = job.pricing?.netMinor ?? 0;
  return net - (job.appliedMinor ?? 0) - (job.depositMinor ?? 0);
}

export function collectedMinor(job: { appliedMinor?: number | null; depositMinor?: number | null }): number {
  return (job.appliedMinor ?? 0) + (job.depositMinor ?? 0);
}
