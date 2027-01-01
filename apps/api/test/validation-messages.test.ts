import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { validationSummary } from '../src/core/http/validation-messages';

describe('validation messages', () => {
  it('explains a short password in plain language', () => {
    const parsed = z.object({ password: z.string().min(10) }).safeParse({ password: 'ali123' });
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    const summary = validationSummary(parsed.error.issues);
    expect(summary.message).toBe('Password must be at least 10 characters.');
    expect(summary.details[0]).toEqual({ path: 'password', message: 'Password must be at least 10 characters.' });
  });
});
