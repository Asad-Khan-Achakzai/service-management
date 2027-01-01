import { describe, expect, it } from 'vitest';
import { parseMajorToMinor } from '@vsp/shared';

describe('parseMajorToMinor', () => {
  it('parses major-unit input into integer minor units', () => {
    expect(parseMajorToMinor('12.5')).toBe(1250);
    expect(parseMajorToMinor('12.50')).toBe(1250);
    expect(parseMajorToMinor('12')).toBe(1200);
    expect(parseMajorToMinor('0')).toBe(0);
    expect(parseMajorToMinor('')).toBeNull();
    expect(parseMajorToMinor('12.555')).toBeNull();
    expect(parseMajorToMinor('-1.00')).toBe(-100);
  });
});
