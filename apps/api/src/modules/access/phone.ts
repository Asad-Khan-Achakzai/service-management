const LOGIN_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Trim and lowercase only. Gmail dots and plus aliases stay part of the identity. */
export function isLoginEmail(email: string): boolean {
  const normalized = normalizeEmail(email);
  return normalized.length > 0 && LOGIN_EMAIL.test(normalized);
}

/** Digits only, preserving a leading plus. Used for the per-company unique phone index. */
export function normalizePhone(phone: string): string {
  const trimmed = phone.trim();
  const plus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '');
  return plus ? `+${digits}` : digits;
}

export function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}
