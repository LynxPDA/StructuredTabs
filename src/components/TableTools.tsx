/**
 * The table controls for the note editor.
 *
 * Inserting a fixed 2×2 table and stopping there left the user with a grid they
 * could not change: no way to add a row, and no way to say how big the table
 * should be before it appeared. Two surfaces fix that — a size picker for the
 * insert, and a menu of row/column commands once the cursor is inside a table.
 *
 * Every command belongs to `@tiptap/extension-table` and is reached through the
 * editor chain; nothing here reimplements how a table is stored, so the markdown
 * round trip is untouched.
 */
import { useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import { Icon, type IconName } from './Icon';
import { t, type TranslationKey } from '@/lib/i18n';

const MAX_ROWS = 6;
const MAX_COLS = 6;

export interface TablePickerProps {
  onPick: (rows: number, cols: number) => void;
  onClose: () => void;
}

/**
 * A 6×6 grid: hovering shows the size that would be inserted, clicking creates
 * exactly that. Six is the largest a note table gets before it is unreadable at
 * sidebar width, and a bigger picker would not fit the card.
 */
export function TablePicker({ onPick, onClose }: TablePickerProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  /*
   * The size the grid is currently promising. It is state rather than a class
   * list written into the DOM: the label and the highlight are the same fact, and
   * splitting that fact between React and an imperative `textContent` write makes
   * them drift the moment either one changes.
   */
  const [hovered, setHovered] = useState({ rows: 2, cols: 2 });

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
  }, [onClose]);

  return (
    <div
      className="table-pop"
      ref={rootRef}
      role="dialog"
      aria-label={t('note.tableInsert')}
      onMouseDown={(event) => event.preventDefault()}
    >
      <div className="table-pop__grid">
        {Array.from({ length: MAX_ROWS }, (_, row) =>
          Array.from({ length: MAX_COLS }, (_, col) => (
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
      <div className="table-pop__size">
        {t('note.tableSize', {
          rows: String(hovered.rows),
          cols: String(hovered.cols),
        })}
      </div>
    </div>
  );
}

/** The row and column commands, shown while the cursor is inside a table. */
export function TableMenu({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const rootRef = useRef<HTMLDivElement>(null);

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
  }, [onClose]);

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
      icon: 'table',
      run: () => editor.chain().focus().toggleHeaderRow().run(),
    },
    {
      label: 'note.tableMerge',
      icon: 'table',
      run: () => editor.chain().focus().mergeCells().run(),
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

  return (
    <div
      className="table-pop table-pop--menu"
      ref={rootRef}
      role="menu"
      aria-label={t('note.tableMenu')}
      onMouseDown={(event) => event.preventDefault()}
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
          <Icon name={item.icon} size={11} />
          {t(item.label)}
        </button>
      ))}
    </div>
  );
}
