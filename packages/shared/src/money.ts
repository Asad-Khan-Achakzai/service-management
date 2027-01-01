/**
 * Money is integer minor units everywhere (fils for AED). No floating point in any
 * calculation or stored amount (plan section 12). Proportional splits use the
 * largest-remainder method so the parts always sum to the whole.
 */

export type Minor = number;

export function assertMinor(value: number, label = 'amount'): Minor {
  if (!Number.isInteger(value)) {
    throw new RangeError(`${label} must be an integer number of minor units, got ${value}`);
  }
  return value;
}

export function sumMinor(values: readonly Minor[]): Minor {
  return values.reduce((acc, v) => acc + assertMinor(v), 0);
}

/**
 * Split `total` into `weights.length` parts proportional to `weights`, with every
 * part an integer and the parts summing exactly to `total` (largest remainder).
 * Negative totals are supported (remainders handled symmetrically).
 */
export function allocateByLargestRemainder(total: Minor, weights: readonly number[]): Minor[] {
  assertMinor(total, 'total');
  if (weights.length === 0) return [];
  if (weights.some(w => w < 0)) throw new RangeError('weights must be non-negative');
  const weightTotal = weights.reduce((a, b) => a + b, 0);
  if (weightTotal === 0) {
    // No basis to split on: put everything on the first part.
    return weights.map((_, i) => (i === 0 ? total : 0));
  }

  const sign = total < 0 ? -1 : 1;
  const abs = Math.abs(total);

  const exact = weights.map(w => (abs * w) / weightTotal);
  const floors = exact.map(Math.floor);
  let remainder = abs - floors.reduce((a, b) => a + b, 0);

  const order = exact
    .map((value, index) => ({ index, frac: value - Math.floor(value) }))
    .sort((a, b) => b.frac - a.frac);

  const result = floors.slice();
  for (let i = 0; i < order.length && remainder > 0; i++) {
    const entry = order[i];
    if (!entry) break;
    result[entry.index] = (result[entry.index] ?? 0) + 1;
    remainder--;
  }

  return result.map(v => v * sign);
}

/** Format minor units as a decimal string with `fractionDigits` (2 for AED). Display only. */
export function formatMinor(value: Minor, fractionDigits = 2): string {
  assertMinor(value);
  const factor = 10 ** fractionDigits;
  const major = value / factor;
  return major.toFixed(fractionDigits);
}

/**
 * Parse a major-unit amount into integer minor units.
 * Uses 2 fraction digits for every currency, matching formatMinor().
 * Empty or invalid input returns null. More than 2 decimal places is invalid.
 */
export function parseMajorToMinor(input: string): number | null {
  const trimmed = input.trim().replace(/,/g, '');
  if (!trimmed) return null;
  if (!/^-?\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const negative = trimmed.startsWith('-');
  const [whole, fraction = ''] = trimmed.replace('-', '').split('.');
  const factor = 100;
  const minor = Number(whole) * factor + Number((fraction + '00').slice(0, 2));
  if (!Number.isInteger(minor)) return null;
  return negative ? -minor : minor;
}

/** A ledger line direction. Debits are positive, credits negative, in balance checks. */
export type Direction = 'debit' | 'credit';

export function signedAmount(direction: Direction, amount: Minor): Minor {
  return direction === 'debit' ? assertMinor(amount) : -assertMinor(amount);
}

/** True when the debits and credits of a set of lines net to zero. */
export function isBalanced(lines: readonly { direction: Direction; amountMinor: Minor }[]): boolean {
  const net = lines.reduce((acc, l) => acc + signedAmount(l.direction, l.amountMinor), 0);
  return net === 0;
}
