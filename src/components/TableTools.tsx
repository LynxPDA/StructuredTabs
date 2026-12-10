/**
 * The table controls for the note editor.
 *
 * Three things were wrong with the first attempt, and all three came from
 * treating a popover as something you can position with CSS:
 *
 * - `.table-pop { right: 8px }` anchored the popover to `.wysiwyg`, which spans
 *   the whole page, so the menu opened 389px to the right of the button that
 *   summoned it and looked like a different control.
 * - The picker stopped at 6×6 because the grid was the only way to choose a
 *   size, and a grid that grows forever stops fitting.
 * - A table's commands were reachable only by pressing the insert button again
 *   with the cursor inside the table, which nobody discovers.
 *
 * So the popover is now rendered into `document.body` and placed from the
 * button's own rectangle, the size is a grid next to two number fields, and the
 * commands also open from a right click inside the table.
 *
 * One command left: merging cells. GFM tables have no notion of a merged cell —
 * `mergeCells` produced `colspan="2"` in the DOM, the markdown serialiser stored
 * `| AAA<br>BBB |`, and the merge was gone after a reload. Offering a command
 * that silently discards what it did is worse than not offering it.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Editor } from '@tiptap/react';
import { Icon, type IconName } from './Icon';
import { t, type TranslationKey } from '@/lib/i18n';

/** Grid shown for the quick pick; the number fields go past it. */
const GRID_ROWS = 8;
const GRID_COLS = 8;
/** Hard ceiling, so a typo cannot ask for a thousand columns. */
const MAX_ROWS = 50;
const MAX_COLS = 20;
/** Gap between the button and the popover. */
const GAP = 4;

/**
 * Places a floating panel under its anchor, flipping when there is no room.
 *
 * The panel lives in `document.body` rather than next to the button because
 * every ancestor of the toolbar has a reason to clip: the note page scrolls, the
 * bar scrolls horizontally, and the split view gives each half its own
 * `overflow`. Measuring the anchor and the panel keeps the popover attached to
 * the button no matter which of those is in the way.
 */
function useAnchoredPosition(
  anchor: HTMLElement | null,
  panel: React.RefObject<HTMLDivElement | null>,
  open: boolean,
) {
  const [style, setStyle] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !anchor || !panel.current) {
      setStyle(null);
      return;
    }
    const place = () => {
      if (!panel.current) return;
      const box = anchor.getBoundingClientRect();
      const size = panel.current.getBoundingClientRect();
      // Align the panel's left edge with the button, then pull it back inside
      // the window if the button sits near the right edge.
      let left = box.left;
      if (left + size.width > window.innerWidth - GAP) {
        left = Math.max(GAP, window.innerWidth - GAP - size.width);
      }
      // Below the button by default; above it when the bottom would be cut off.
      let top = box.bottom + GAP;
      if (top + size.height > window.innerHeight - GAP) {
        top = Math.max(GAP, box.top - GAP - size.height);
      }
      setStyle({ left, top });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, anchor, panel]);

  return style;
}

/** Closes a popover on an outside mousedown or Escape. */
function useDismiss(rootRef: React.RefObject<HTMLDivElement | null>, onClose: () => void) {
  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [rootRef, onClose]);
}

/**
 * Keeps the editor's selection while the popover is used — but not so eagerly
 * that its own inputs stop working.
 *
 * A blanket `preventDefault` on mousedown stopped the browser from focusing the
 * size fields: clicking "Rows" left the caret in the editor, typing went into the
 * note, and Insert read the untouched default. Only clicks that land on something
 * non-focusable should be swallowed.
 */
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function keepSelection(event: React.MouseEvent) {
  const target = event.target as HTMLElement;
  if (target.closest('input, textarea, select, button.table-pop__insert')) return;
  event.preventDefault();
}

export interface TablePickerProps {
  anchor: HTMLElement | null;
  onPick: (rows: number, cols: number) => void;
  onClose: () => void;
}

/**
 * A grid for the common sizes plus two fields for anything bigger.
 *
 * The grid stays small enough to read at a glance; the fields exist because the
 * grid used to be the ceiling — 6×6, with no way to ask for seven.
 */
export function TablePicker({ anchor, onPick, onClose }: TablePickerProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState({ rows: 2, cols: 2 });
  const [rows, setRows] = useState('2');
  const [cols, setCols] = useState('2');
  const position = useAnchoredPosition(anchor, rootRef, true);
  useDismiss(rootRef, onClose);

  // The fields follow the grid while the pointer moves, so the two never show
  // different numbers; they stop following once the user types in them.
  const [edited, setEdited] = useState(false);
  useEffect(() => {
    if (edited) return;
    setRows(String(hovered.rows));
    setCols(String(hovered.cols));
  }, [hovered, edited]);

  const submit = () => {
    const r = clamp(Number.parseInt(rows, 10) || 1, 1, MAX_ROWS);
    const c = clamp(Number.parseInt(cols, 10) || 1, 1, MAX_COLS);
    onPick(r, c);
    onClose();
  };

  const panel = (
    <div
      className="table-pop"
      ref={rootRef}
      role="dialog"
      aria-label={t('note.tableInsert')}
      style={position ? { left: position.left, top: position.top } : { visibility: 'hidden' }}
      onMouseDown={keepSelection}
    >
      <div className="table-pop__grid" style={{ gridTemplateColumns: `repeat(${GRID_COLS}, 18px)` }}>
        {Array.from({ length: GRID_ROWS }, (_, row) =>
          Array.from({ length: GRID_COLS }, (_, col) => (
            <button
              key={`${row}-${col}`}
              type="button"
              aria-label={t('note.tableSize', { rows: String(row + 1), cols: String(col + 1) })}
              className={`table-pop__cell${row < hovered.rows && col < hovered.cols ? ' is-on' : ''}`}
              onMouseEnter={() => setHovered({ rows: row + 1, cols: col + 1 })}
              onFocus={() => setHovered({ rows: row + 1, cols: col + 1 })}
              onClick={() => {
                onPick(row + 1, col + 1);
                onClose();
              }}
            />
          )),
        )}
      </div>
      <div className="table-pop__fields">
        <label className="table-pop__field">
          <span>{t('note.tableRows')}</span>
          <input
            type="text"
            inputMode="numeric"
            value={rows}
            aria-label={t('note.tableRows')}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => {
              setEdited(true);
              setRows(event.target.value.replace(/\D/g, '').slice(0, 3));
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') submit();
            }}
          />
        </label>
        <label className="table-pop__field">
          <span>{t('note.tableCols')}</span>
          <input
            type="text"
            inputMode="numeric"
            value={cols}
            aria-label={t('note.tableCols')}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => {
              setEdited(true);
              setCols(event.target.value.replace(/\D/g, '').slice(0, 3));
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') submit();
            }}
          />
        </label>
        <button type="button" className="table-pop__insert" onClick={submit}>
          {t('note.tableInsertAction')}
        </button>
      </div>
    </div>
  );

  return createPortal(panel, document.body);
}

/** The row and column commands, shown while the cursor is inside a table. */
export function TableMenu({
  editor,
  anchor,
  onClose,
}: {
  editor: Editor;
  anchor: HTMLElement | null;
  onClose: () => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const position = useAnchoredPosition(anchor, rootRef, true);
  useDismiss(rootRef, onClose);

  const items: Array<{
    label: TranslationKey;
    icon: IconName;
    run: () => void;
    danger?: boolean;
  }> = [
    {
      label: 'note.tableRowAfter',
      icon: 'table-add-row',
      run: () => editor.chain().focus().addRowAfter().run(),
    },
    {
      label: 'note.tableRowBefore',
      icon: 'table-add-row',
      run: () => editor.chain().focus().addRowBefore().run(),
    },
    {
      label: 'note.tableColAfter',
      icon: 'table-add-col',
      run: () => editor.chain().focus().addColumnAfter().run(),
    },
    {
      label: 'note.tableColBefore',
      icon: 'table-add-col',
      run: () => editor.chain().focus().addColumnBefore().run(),
    },
    {
      label: 'note.tableToggleHeader',
      icon: 'table-row',
      run: () => editor.chain().focus().toggleHeaderRow().run(),
    },
    {
      label: 'note.tableDeleteRow',
      icon: 'trash',
      danger: true,
      run: () => editor.chain().focus().deleteRow().run(),
    },
    {
      label: 'note.tableDeleteCol',
      icon: 'trash',
      danger: true,
      run: () => editor.chain().focus().deleteColumn().run(),
    },
    {
      label: 'note.tableDelete',
      icon: 'trash',
      danger: true,
      run: () => editor.chain().focus().deleteTable().run(),
    },
  ];

  const panel = (
    <div
      className="table-pop table-pop--menu"
      ref={rootRef}
      role="menu"
      aria-label={t('note.tableMenu')}
      style={position ? { left: position.left, top: position.top } : { visibility: 'hidden' }}
      onMouseDown={keepSelection}
    >
      {items.map((item) => (
        <button
          key={item.label}
          type="button"
          role="menuitem"
          className={`table-pop__item${item.danger ? ' is-danger' : ''}`}
          onClick={() => {
            item.run();
            onClose();
          }}
        >
          <Icon name={item.icon} size={14} />
          {t(item.label)}
        </button>
      ))}
    </div>
  );

  return createPortal(panel, document.body);
}
