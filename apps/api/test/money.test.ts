import { describe, expect, it } from 'vitest';
import { allocateByLargestRemainder, isBalanced, sumMinor } from '@vsp/shared';

describe('money helpers (plan section 12)', () => {
  it('splits with largest remainder so parts sum to the total', () => {
    const parts = allocateByLargestRemainder(100, [1, 1, 1]);
    expect(sumMinor(parts)).toBe(100);
    expect(parts).toEqual([34, 33, 33]);
  });

  it('splits proportionally to weights', () => {
    const parts = allocateByLargestRemainder(1000, [3, 1]);
    expect(parts).toEqual([750, 250]);
    expect(sumMinor(parts)).toBe(1000);
  });

  it('checks that debits equal credits', () => {
    expect(
      isBalanced([
        { direction: 'debit', amountMinor: 150 },
        { direction: 'credit', amountMinor: 150 }
      ])
    ).toBe(true);
    expect(
      isBalanced([
        { direction: 'debit', amountMinor: 150 },
        { direction: 'credit', amountMinor: 140 }
      ])
    ).toBe(false);
  });
});
