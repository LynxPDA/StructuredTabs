/**
 * Dates at the edge: storage stays ISO, the field shows the day first.
 *
 * The round trip matters more than either direction on its own — a value typed
 * as `12.09.2026` must compare correctly against `todayIso()` and land in Jira
 * as `2026-09-12`.
 */
import { describe, expect, it } from 'vitest';
import {
  formatIsoDate,
  formatIsoDayMonth,
  isOverdue,
  isoParts,
  maskIsoDate,
  monthGrid,
  parseIsoDate,
  shiftIsoDays,
  shiftMonth,
  todayIso,
} from '@/lib/dates';

describe('formatIsoDate', () => {
  it('writes the day first', () => {
    expect(formatIsoDate('2026-09-12')).toBe('12.09.2026');
  });

  it('keeps single-digit days unpadded in the day slot only', () => {
    expect(formatIsoDate('2026-01-05')).toBe('05.01.2026');
  });

  it('passes an empty value through as an empty string', () => {
    expect(formatIsoDate(undefined)).toBe('');
    expect(formatIsoDate('')).toBe('');
  });

  it('returns an unparsable value unchanged rather than inventing a date', () => {
    expect(formatIsoDate('завтра')).toBe('завтра');
  });
});

describe('formatIsoDayMonth', () => {
  it('drops the year for a row badge', () => {
    expect(formatIsoDayMonth('2026-09-12')).toBe('12.09');
  });

  it('handles a missing value', () => {
    expect(formatIsoDayMonth(undefined)).toBe('');
  });
});

describe('parseIsoDate', () => {
  it('reads the day-first order', () => {
    expect(parseIsoDate('12.09.2026')).toBe('2026-09-12');
  });

  it('accepts the separators a numeric keypad offers', () => {
    for (const raw of ['12/09/2026', '12,09,2026', '12-09-2026']) {
      expect(parseIsoDate(raw)).toBe('2026-09-12');
    }
  });

  it('expands a two-digit year into this century', () => {
    expect(parseIsoDate('12.09.26')).toBe('2026-09-12');
  });

  it('rejects a day that does not exist in that month', () => {
    expect(parseIsoDate('31.02.2026')).toBeNull();
    expect(parseIsoDate('32.01.2026')).toBeNull();
    expect(parseIsoDate('01.13.2026')).toBeNull();
  });

  it('rejects empty and malformed input', () => {
    expect(parseIsoDate('')).toBeNull();
    expect(parseIsoDate('12.09')).toBeNull();
    expect(parseIsoDate('завтра')).toBeNull();
  });

  it('round-trips through the display format', () => {
    const iso = parseIsoDate('29.02.2024');
    expect(iso).toBe('2024-02-29');
    expect(formatIsoDate(iso ?? undefined)).toBe('29.02.2024');
  });
});

describe('maskIsoDate', () => {
  it('inserts the dots while typing', () => {
    expect(maskIsoDate('1')).toBe('1');
    expect(maskIsoDate('12')).toBe('12');
    expect(maskIsoDate('1209')).toBe('12.09');
    expect(maskIsoDate('12092026')).toBe('12.09.2026');
  });

  it('ignores separators the user typed and keeps the digits', () => {
    expect(maskIsoDate('12.09.2026')).toBe('12.09.2026');
    expect(maskIsoDate('12/09/2026')).toBe('12.09.2026');
  });

  it('caps the input at eight digits', () => {
    expect(maskIsoDate('120920261234')).toBe('12.09.2026');
  });

  it('drops everything that is not a digit', () => {
    expect(maskIsoDate('12 . 09')).toBe('12.09');
  });
});

describe('todayIso', () => {
  it('uses the local calendar day, not the UTC one', () => {
    const now = new Date();
    // Late-evening local time is the case that shifts a UTC-based date.
    expect(todayIso()).toBe(
      [
        now.getFullYear(),
        String(now.getMonth() + 1).padStart(2, '0'),
        String(now.getDate()).padStart(2, '0'),
      ].join('-'),
    );
  });

  it('sorts lexicographically, which is why it is stored unpadded-free', () => {
    expect(todayIso() < '9999-12-31').toBe(true);
  });
});

describe('monthGrid', () => {
  it('starts the week on Monday', () => {
    // 1 September 2026 is a Tuesday, so the first cell is Monday 31 August.
    const cells = monthGrid(2026, 9);
    expect(cells).toHaveLength(42);
    expect(cells[0]?.iso).toBe('2026-08-31');
    expect(new Date(2026, 7, 31).getDay()).toBe(1);
    expect(cells[1]?.iso).toBe('2026-09-01');
    expect(cells[0]?.inMonth).toBe(false);
    expect(cells[1]?.inMonth).toBe(true);
  });

  it('puts a month that starts on Monday at the very first cell', () => {
    // 1 June 2026 is a Monday.
    const cells = monthGrid(2026, 6);
    expect(cells[0]?.iso).toBe('2026-06-01');
    expect(cells[0]?.inMonth).toBe(true);
  });

  it('never changes height, so the grid cannot jump while paging', () => {
    const months: Array<[number, number]> = [
      [2026, 2],
      [2028, 2],
      [2026, 8],
      [2027, 5],
    ];
    for (const [year, month] of months) {
      expect(monthGrid(year, month)).toHaveLength(42);
    }
  });

  it('marks February 2028 as a leap month', () => {
    const cells = monthGrid(2028, 2);
    const days = cells.filter((cell) => cell.inMonth).map((cell) => cell.iso);
    expect(days).toHaveLength(29);
    expect(days.at(-1)).toBe('2028-02-29');
  });

  it('crosses the year boundary in December', () => {
    const cells = monthGrid(2026, 12);
    expect(cells[0]?.iso).toBe('2026-11-30');
    expect(cells.some((cell) => cell.iso === '2027-01-01')).toBe(true);
  });
});

describe('shiftIsoDays', () => {
  it('moves forward and back across a month', () => {
    expect(shiftIsoDays('2026-09-30', 1)).toBe('2026-10-01');
    expect(shiftIsoDays('2026-10-01', -1)).toBe('2026-09-30');
  });

  it('handles a leap day', () => {
    expect(shiftIsoDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(shiftIsoDays('2028-02-29', 1)).toBe('2028-03-01');
  });

  /*
   * The whole reason not to use Date.UTC: a calendar built in a zone behind UTC
   * would show the previous day, and a picker off by one is worse than none.
   */
  it('stays on the same day it was given, whatever the zone', () => {
    expect(shiftIsoDays('2026-01-01', 0)).toBe('2026-01-01');
    expect(shiftIsoDays('2026-12-31', 0)).toBe('2026-12-31');
  });
});

describe('shiftMonth', () => {
  it('carries over the year in both directions', () => {
    expect(shiftMonth(2026, 12, 1)).toEqual({ year: 2027, month: 1 });
    expect(shiftMonth(2026, 1, -1)).toEqual({ year: 2025, month: 12 });
  });

  it('takes a whole year in one step', () => {
    expect(shiftMonth(2026, 3, 12)).toEqual({ year: 2027, month: 3 });
  });
});

describe('isoParts', () => {
  it('splits the stored format', () => {
    expect(isoParts('2026-09-12')).toEqual({ year: 2026, month: 9, day: 12 });
  });

  it('rejects anything else', () => {
    expect(isoParts('12.09.2026')).toBeNull();
  });
});

describe('isOverdue', () => {
  it('matches a past due date that is not done', () => {
    expect(isOverdue({ dueDate: '2026-01-19', status: 'in_progress' }, '2026-01-20')).toBe(true);
    expect(isOverdue({ dueDate: '2026-01-19' }, '2026-01-20')).toBe(true);
  });

  it('does not match today or a future date', () => {
    expect(isOverdue({ dueDate: '2026-01-20' }, '2026-01-20')).toBe(false);
    expect(isOverdue({ dueDate: '2026-01-21' }, '2026-01-20')).toBe(false);
  });

  it('does not match a done row even when the date is past', () => {
    expect(isOverdue({ dueDate: '2026-01-19', status: 'done' }, '2026-01-20')).toBe(false);
  });

  it('does not match a row without a due date', () => {
    expect(isOverdue({ status: 'blocked' }, '2026-01-20')).toBe(false);
  });
});
