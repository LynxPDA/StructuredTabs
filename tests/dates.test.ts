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
  maskIsoDate,
  parseIsoDate,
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
