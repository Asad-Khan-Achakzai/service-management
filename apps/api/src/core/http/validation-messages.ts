import type { ZodIssue } from 'zod';

function fieldLabel(path: (string | number)[]): string {
  const last = [...path].reverse().find(part => typeof part === 'string');
  if (!last) return 'This field';
  const spaced = String(last).replace(/([A-Z])/g, ' $1').replace(/[_-]+/g, ' ').trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

export function humanizeZodIssue(issue: ZodIssue): string {
  const label = fieldLabel(issue.path);

  if (issue.code === 'too_small' && issue.type === 'string') {
    return issue.minimum === 1
      ? `${label} is required.`
      : `${label} must be at least ${issue.minimum} characters.`;
  }

  if (issue.code === 'too_big' && issue.type === 'string') {
    return `${label} must be at most ${issue.maximum} characters.`;
  }

  if (issue.code === 'invalid_string' && issue.validation === 'email') {
    return `${label} must be a valid email address.`;
  }

  if (issue.code === 'invalid_type') {
    if (issue.received === 'undefined' || issue.received === 'null') return `${label} is required.`;
    return `${label} must be a ${issue.expected}.`;
  }

  if (issue.code === 'invalid_enum_value') {
    return `${label} must be one of: ${issue.options.join(', ')}.`;
  }

  return `${label}: ${issue.message}`;
}

export function validationSummary(issues: ZodIssue[]): { message: string; details: { path: string; message: string }[] } {
  const details = issues.map(issue => ({
    path: issue.path.join('.'),
    message: humanizeZodIssue(issue)
  }));
  const message = details.map(item => item.message).filter(Boolean).join(' ') || 'Please check the form and try again.';
  return { message, details };
}
