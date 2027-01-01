import { Company } from '../access/models';
import { requireTenantContext } from '../../core/db/tenant-context';

export function isIanaTimezone(value: string): boolean {
  if (!value || value.length > 80) return false;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: value }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

export async function companyTimezone(): Promise<string> {
  const company = await Company.findById(requireTenantContext().companyId).select('timezone');
  return company?.timezone || 'Asia/Dubai';
}

export function civilDateInZone(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

export async function companyToday(): Promise<string> {
  return civilDateInZone(new Date(), await companyTimezone());
}
