/**
 * Dates as calendar days.
 *
 * The database keeps `YYYY-MM-DD`: it compares lexicographically, matches Jira's
 * `duedate`, and survives time zones. The interface shows the day first
 * (`DD.MM.YYYY`), which is how the reader expects a deadline to be written;
 * the two formats are converted only at the edge.
 */

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Today as `YYYY-MM-DD` in local time, matching the stored format. */
export function todayIso(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

/** `2026-09-12` → `12.09.2026`; anything unparsable comes back unchanged. */
export function formatIsoDate(iso: string | undefined): string {
  if (!iso) return '';
  const match = ISO.exec(iso);
  if (!match) return iso;
  const [, year, month, day] = match;
  return `${day}.${month}.${year}`;
}

/** `2026-09-12` → `12.09`, for a row badge that has no space for the year. */
export function formatIsoDayMonth(iso: string | undefined): string {
  if (!iso) return '';
  const match = ISO.exec(iso);
  if (!match) return iso;
  const [, , month, day] = match;
  return `${day}.${month}`;
}

/**
 * Parses a typed `DD.MM.YYYY` into the stored format.
 *
 * Accepts a two-digit year as `20xx`, and the dot may be any of `.`, `,`, `/`
 * or `-`, because a numeric keypad on some layouts offers only one of them.
 * Returns null for anything that is not a real calendar day: `31.02.2026` is a
 * typo, not a date, and storing it would break the overdue comparison.
 */
export function parseIsoDate(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = /^(\d{1,2})[.,/\-](\d{1,2})[.,/\-](\d{2}|\d{4})$/.exec(trimmed);
  if (!match) return null;
  const [, dayPart = '', monthPart = '', yearPart = ''] = match;
  const day = Number(dayPart);
  const month = Number(monthPart);
  const year = yearPart.length === 2 ? 2000 + Number(yearPart) : Number(yearPart);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  // Round-tripping catches 31.02: the date object rolls it into March.
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Keeps typed digits turning into a date without fighting the cursor.
 *
 * Only digits and separators survive, capped at eight digits; the dots are
 * inserted after the day and the month so the field reads `12.09.2026` while
 * the user types `12092026`.
 */
export function maskIsoDate(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}.${digits.slice(2)}`;
  return `${digits.slice(0, 2)}.${digits.slice(2, 4)}.${digits.slice(4)}`;
}
