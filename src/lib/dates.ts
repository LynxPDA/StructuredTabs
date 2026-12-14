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

/**
 * Whether a row's deadline is in the past. Done rows never count as overdue;
 * this is the one predicate shared by the row badge, the properties card and
 * the quick filter.
 */
export function isOverdue(
  node: { dueDate?: string; status?: string },
  today = todayIso(),
): boolean {
  return Boolean(node.dueDate && node.dueDate < today && node.status !== 'done');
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

/**
 * A calendar month as six weeks of days, starting on Monday.
 *
 * Six rows is the largest a month needs, so the grid never changes height while
 * the user pages through it. The days that belong to the neighbouring months are
 * kept rather than blanked: they let a deadline at the start of a month be
 * reached without paging back.
 */
export interface CalendarCell {
  /** `YYYY-MM-DD` for the day this cell stands for. */
  iso: string;
  /** False for a trailing or leading day of another month. */
  inMonth: boolean;
}

/** Formats a year/month/day triple as the stored format, without a Date. */
function isoFromParts(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Same day arithmetic as `parseIsoDate`, done in local time on purpose.
 *
 * `Date.UTC` would make a calendar built in a zone behind UTC show the previous
 * day, and a picker that is off by one is worse than no picker.
 */
export function monthGrid(year: number, month: number): CalendarCell[] {
  const first = new Date(year, month - 1, 1);
  // getDay() is 0 for Sunday; the grid starts on Monday, so Sunday becomes 6.
  const offset = (first.getDay() + 6) % 7;
  const cells: CalendarCell[] = [];
  for (let index = 0; index < 42; index += 1) {
    const day = new Date(year, month - 1, 1 - offset + index);
    cells.push({
      iso: isoFromParts(day.getFullYear(), day.getMonth() + 1, day.getDate()),
      inMonth: day.getMonth() === month - 1 && day.getFullYear() === year,
    });
  }
  return cells;
}

/** Moves an `YYYY-MM-DD` by a number of days, staying in local time. */
export function shiftIsoDays(iso: string, days: number): string {
  const match = ISO.exec(iso);
  if (!match) return iso;
  const [, year = '', month = '', day = ''] = match;
  const shifted = new Date(Number(year), Number(month) - 1, Number(day) + days);
  return isoFromParts(shifted.getFullYear(), shifted.getMonth() + 1, shifted.getDate());
}

/** Steps a year/month pair by whole months, carrying the year over. */
export function shiftMonth(
  year: number,
  month: number,
  delta: number,
): { year: number; month: number } {
  const zeroBased = year * 12 + (month - 1) + delta;
  return { year: Math.floor(zeroBased / 12), month: (zeroBased % 12) + 1 };
}

/** Splits the stored format into the parts a month grid needs. */
export function isoParts(iso: string): { year: number; month: number; day: number } | null {
  const match = ISO.exec(iso);
  if (!match) return null;
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}
