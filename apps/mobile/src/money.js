/** VSP stores money as integer minor units. Display uses 2 fraction digits, matching formatMinor() and web money(). */
export const FRACTION_DIGITS = 2;
const FACTOR = 10 ** FRACTION_DIGITS;

export function currencyFromWorkspace(workspace) {
  return {
    currency: workspace?.currency ?? workspace?.company?.currency ?? null,
    locale: workspace?.company?.settings?.locale ?? null
  };
}

export function isMinor(value) {
  return typeof value === 'number' && Number.isInteger(value);
}

export function minorToMajor(minor) {
  return minor / FACTOR;
}

export function parseMajorToMinor(input) {
  const trimmed = String(input ?? '').trim().replace(/,/g, '');
  if (!trimmed) return null;
  if (!/^-?\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const negative = trimmed.startsWith('-');
  const [whole, fraction = ''] = trimmed.replace('-', '').split('.');
  const minor = Number(whole) * FACTOR + Number((fraction + '00').slice(0, 2));
  if (!Number.isInteger(minor)) return null;
  return negative ? -minor : minor;
}

export function formatMoney(minor, config = {}) {
  if (minor == null) return '—';
  if (!isMinor(minor)) return '—';
  const locale = config.locale || 'en';
  const major = minorToMajor(minor);
  let amount;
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

export function amountDueMinor(job) {
  const net = job?.pricing?.netMinor ?? 0;
  return net - (job?.appliedMinor ?? 0) - (job?.depositMinor ?? 0);
}

export function collectedMinor(job) {
  return (job?.appliedMinor ?? 0) + (job?.depositMinor ?? 0);
}
