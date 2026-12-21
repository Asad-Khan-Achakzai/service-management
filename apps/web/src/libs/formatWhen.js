/**
 * Format a timestamp the same way on the server and in the browser.
 * `toLocaleString()` without a locale follows the runtime locale, which is why
 * support-session hydration failed: the server wrote 19/12/2026, 19:41:32 and
 * the browser wrote 12/19/2026, 7:41:32 PM.
 */
export function formatWhen(value, timeZone = 'UTC') {
  if (!value) return '—'
  const date = new Date(value)

  if (Number.isNaN(date.getTime())) return '—'

  const options = {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    timeZone: timeZone || 'UTC'
  }

  try {
    return new Intl.DateTimeFormat('en-GB', options).format(date)
  } catch {
    return new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' }).format(date)
  }
}
