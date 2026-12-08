/**
 * A month grid that picks one day.
 *
 * The text field stays the primary way to type a date: it is faster for a known
 * value, and it already worked. This exists for the other case — looking at a
 * month and choosing a day — which `input[type=date]` used to cover before it was
 * dropped for rendering dates in the engine's locale rather than the extension's.
 *
 * Nothing here uses `toLocaleDateString`: the panel is bilingual by its own
 * dictionary, and the browser's idea of a month name is neither language.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Icon } from './Icon';
import { isoParts, monthGrid, shiftIsoDays, shiftMonth, todayIso } from '@/lib/dates';
import { t, type TranslationKey } from '@/lib/i18n';

const MONTH_KEYS: TranslationKey[] = [
  'cal.month.1',
  'cal.month.2',
  'cal.month.3',
  'cal.month.4',
  'cal.month.5',
  'cal.month.6',
  'cal.month.7',
  'cal.month.8',
  'cal.month.9',
  'cal.month.10',
  'cal.month.11',
  'cal.month.12',
];

const DAY_KEYS: TranslationKey[] = [
  'cal.mon',
  'cal.tue',
  'cal.wed',
  'cal.thu',
  'cal.fri',
  'cal.sat',
  'cal.sun',
];

export interface CalendarPopoverProps {
  /** Currently stored day, or undefined for an empty field. */
  value: string | undefined;
  /** Called with `YYYY-MM-DD`, or undefined when the day is cleared. */
  onPick: (iso: string | undefined) => void;
  onClose: () => void;
}

export function CalendarPopover({ value, onPick, onClose }: CalendarPopoverProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const today = todayIso();
  const start = isoParts(value ?? '') ?? isoParts(today) ?? { year: 2026, month: 1, day: 1 };
  const [shown, setShown] = useState({ year: start.year, month: start.month });
  const [active, setActive] = useState<string>(value ?? today);
  /*
   * Which way the panel opens.
   *
   * The due-date field is the second of two in a row, so a panel pinned to its
   * left edge ran past the sidebar: measured at right=426 in a 380px panel. It
   * now flips to the right edge when the left one would overflow, and upwards
   * when there is not enough room below.
   */
  const [flipX, setFlipX] = useState(false);
  const [flipY, setFlipY] = useState(false);

  useLayoutEffect(() => {
    const host = rootRef.current?.parentElement;
    if (!host) return;
    const rect = host.getBoundingClientRect();
    const panelWidth = 194;
    const panelHeight = 222;
    const margin = 8;
    setFlipX(rect.left + panelWidth > window.innerWidth - margin);
    setFlipY(rect.bottom + 3 + panelHeight > window.innerHeight - margin);
  }, []);

  const cells = useMemo(() => monthGrid(shown.year, shown.month), [shown]);
  const label = t('props.month', {
    month: t(MONTH_KEYS[shown.month - 1] as TranslationKey),
    year: String(shown.year),
  });

  /*
   * A click anywhere else closes the calendar, and so does Escape. Clicks inside
   * are ignored so a day can be chosen without the panel vanishing underneath.
   */
  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
        return;
      }
      const step = (days: number) => {
        event.preventDefault();
        setActive((current) => {
          const next = shiftIsoDays(current, days);
          const parts = isoParts(next);
          if (parts && (parts.month !== shown.month || parts.year !== shown.year)) {
            setShown({ year: parts.year, month: parts.month });
          }
          return next;
        });
      };
      if (event.key === 'ArrowLeft') step(-1);
      if (event.key === 'ArrowRight') step(1);
      if (event.key === 'ArrowUp') step(-7);
      if (event.key === 'ArrowDown') step(7);
      if (event.key === 'PageUp' || event.key === 'PageDown') {
        event.preventDefault();
        setShown((current) =>
          shiftMonth(current.year, current.month, event.key === 'PageUp' ? -1 : 1),
        );
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        onPick(active);
        onClose();
      }
    };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [active, onClose, onPick, shown.month, shown.year]);

  return (
    <div
      className={`calendar${flipX ? ' is-flipped-x' : ''}${flipY ? ' is-flipped-y' : ''}`}
      ref={rootRef}
      role="dialog"
      aria-label={t('props.calendar')}
      // The row under the card reacts to clicks; a day is not a row action.
      onClick={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div className="calendar__head">
        <button
          type="button"
          className="calendar__nav"
          title={t('props.prevMonth')}
          aria-label={t('props.prevMonth')}
          onClick={() => setShown((current) => shiftMonth(current.year, current.month, -1))}
        >
          <Icon name="chevron" size={11} className="calendar__prev" />
        </button>
        <span className="calendar__label">{label}</span>
        <button
          type="button"
          className="calendar__nav"
          title={t('props.nextMonth')}
          aria-label={t('props.nextMonth')}
          onClick={() => setShown((current) => shiftMonth(current.year, current.month, 1))}
        >
          <Icon name="chevron" size={11} />
        </button>
      </div>

      <div className="calendar__week" aria-hidden="true">
        {DAY_KEYS.map((key) => (
          <span key={key} className="calendar__dow">
            {t(key)}
          </span>
        ))}
      </div>

      <div className="calendar__grid" role="grid">
        {cells.map((cell) => {
          const classes = [
            'calendar__day',
            cell.inMonth ? '' : 'is-outside',
            cell.iso === value ? 'is-selected' : '',
            cell.iso === today ? 'is-today' : '',
            cell.iso === active ? 'is-active' : '',
          ]
            .filter(Boolean)
            .join(' ');
          return (
            <button
              key={cell.iso}
              type="button"
              role="gridcell"
              className={classes}
              aria-selected={cell.iso === value}
              onClick={() => {
                setActive(cell.iso);
                onPick(cell.iso);
                onClose();
              }}
            >
              {cell.iso.slice(8)}
            </button>
          );
        })}
      </div>

      <div className="calendar__foot">
        <button
          type="button"
          className="props-action"
          onClick={() => {
            setShown(isoParts(today) ?? shown);
            setActive(today);
            onPick(today);
            onClose();
          }}
        >
          {t('props.today')}
        </button>
        <button
          type="button"
          className="props-action"
          onClick={() => {
            onPick(undefined);
            onClose();
          }}
        >
          {t('common.clear')}
        </button>
      </div>
    </div>
  );
}
