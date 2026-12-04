/**
 * The properties card that expands under a row.
 *
 * Everything here edits one node and commits immediately: the sidebar is a
 * narrow surface without a save button, and a half-typed date is still a valid
 * state to keep. Text fields debounce so typing does not write per keystroke.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from './Icon';
import { ACCENT_COLORS, ACCENT_KEYS, ACCENT_LABELS, type AccentKey } from '@/lib/colors';
import { STATUS_LABELS, type NodeStatus, type TreeNode } from '@/lib/types';

const STATUS_ORDER: NodeStatus[] = ['todo', 'in_progress', 'blocked', 'done'];

/** Today as `YYYY-MM-DD` in local time, matching the stored format. */
export function todayIso(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

export interface NodePropsDrawerProps {
  node: TreeNode;
  accent?: AccentKey;
  /** Every label already used in the workspace, for autocompletion. */
  knownLabels: string[];
  onPatch: (patch: Partial<TreeNode>) => void;
  onPickColor: (color: AccentKey | undefined) => void;
  onPromoteNote: () => void;
  onClose: () => void;
}

export function NodePropsDrawer(props: NodePropsDrawerProps) {
  const { node, accent, knownLabels, onPatch, onPickColor, onPromoteNote, onClose } = props;
  const [note, setNote] = useState(node.inlineNote ?? '');
  const [labelDraft, setLabelDraft] = useState('');
  const noteTimer = useRef<number | null>(null);

  // A different row reuses this component; reset the drafts with it.
  useEffect(() => {
    setNote(node.inlineNote ?? '');
    setLabelDraft('');
  }, [node.id, node.inlineNote]);

  useEffect(() => () => {
    if (noteTimer.current !== null) window.clearTimeout(noteTimer.current);
  }, []);

  const labels = node.labels ?? [];
  const suggestions = useMemo(() => {
    const query = labelDraft.trim().toLowerCase();
    if (!query) return [];
    return knownLabels
      .filter((label) => label.toLowerCase().includes(query) && !labels.includes(label))
      .slice(0, 6);
  }, [labelDraft, knownLabels, labels]);

  const overdue = Boolean(
    node.dueDate && node.dueDate < todayIso() && node.status !== 'done',
  );

  const commitNote = (value: string) => {
    setNote(value);
    if (noteTimer.current !== null) window.clearTimeout(noteTimer.current);
    noteTimer.current = window.setTimeout(() => {
      onPatch({ inlineNote: value.trim() ? value : undefined });
    }, 300);
  };

  const addLabel = (label: string) => {
    const clean = label.trim();
    if (!clean || labels.includes(clean)) return;
    onPatch({ labels: [...labels, clean] });
    setLabelDraft('');
  };

  const removeLabel = (label: string) => {
    const next = labels.filter((item) => item !== label);
    onPatch({ labels: next.length ? next : undefined });
  };

  return (
    <div
      className="props-drawer"
      // The row underneath is clickable; the card must not trigger it.
      onClick={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div className="props-row">
        <span className="props-label">Статус</span>
        <div className="props-segments">
          {STATUS_ORDER.map((status) => (
            <button
              key={status}
              type="button"
              className={`props-segment${node.status === status ? ' is-on' : ''}`}
              onClick={() => onPatch({ status: node.status === status ? undefined : status })}
            >
              {STATUS_LABELS[status]}
            </button>
          ))}
        </div>
      </div>

      <div className="props-row">
        <span className="props-label">Сроки</span>
        <div className="props-dates">
          <input
            type="date"
            className="props-input props-input--date"
            value={node.startDate ?? ''}
            title="Начало"
            onChange={(event) => onPatch({ startDate: event.target.value || undefined })}
          />
          <span className="props-dash">→</span>
          <input
            type="date"
            className={`props-input props-input--date${overdue ? ' is-overdue' : ''}`}
            value={node.dueDate ?? ''}
            title={overdue ? 'Просрочено' : 'Окончание'}
            onChange={(event) => onPatch({ dueDate: event.target.value || undefined })}
          />
        </div>
      </div>

      <div className="props-row">
        <span className="props-label">Лейблы</span>
        <div className="props-labels">
          {labels.map((label) => (
            <span key={label} className="props-chip">
              {label}
              <button
                type="button"
                className="props-chip__x"
                title="Убрать лейбл"
                onClick={() => removeLabel(label)}
              >
                <Icon name="close" size={9} />
              </button>
            </span>
          ))}
          <input
            className="props-input props-input--label"
            value={labelDraft}
            placeholder={labels.length ? '' : 'добавить…'}
            onChange={(event) => setLabelDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                addLabel(labelDraft);
              } else if (event.key === 'Backspace' && !labelDraft) {
                // Backspace on an empty field drops the last chip, like a token input.
                const last = labels[labels.length - 1];
                if (last) removeLabel(last);
              }
            }}
          />
        </div>
        {suggestions.length > 0 && (
          <div className="props-suggest">
            {suggestions.map((label) => (
              <button
                key={label}
                type="button"
                className="props-suggest__item"
                onClick={() => addLabel(label)}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="props-row">
        <span className="props-label">Цвет</span>
        <div className="props-colors">
          {ACCENT_KEYS.map((key) => (
            <button
              key={key}
              type="button"
              className={`props-color${accent === key ? ' is-on' : ''}`}
              style={{ background: ACCENT_COLORS[key] }}
              title={ACCENT_LABELS[key]}
              aria-label={ACCENT_LABELS[key]}
              onClick={() => onPickColor(accent === key ? undefined : key)}
            />
          ))}
        </div>
      </div>

      <div className="props-row props-row--note">
        <span className="props-label">Заметка</span>
        <textarea
          className="props-input props-textarea"
          rows={2}
          value={note}
          placeholder="Короткая заметка к вкладке…"
          onChange={(event) => commitNote(event.target.value)}
        />
      </div>

      <div className="props-actions">
        {note.trim() && (
          <button type="button" className="props-action" onClick={onPromoteNote}>
            <Icon name="note" size={11} /> В полную заметку
          </button>
        )}
        <button type="button" className="props-action" onClick={onClose}>
          Свернуть
        </button>
      </div>
    </div>
  );
}
