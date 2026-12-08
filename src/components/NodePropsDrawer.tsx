/**
 * The properties card that expands under a row.
 *
 * Everything here edits one node and commits immediately: the sidebar is a
 * narrow surface without a save button, and a half-typed date is still a valid
 * state to keep. Text fields debounce so typing does not write per keystroke.
 *
 * Dates are typed as `ДД.ММ.ГГГГ` rather than using `input[type=date]`: the
 * native control renders in the engine's locale, which put the month first on
 * an English Chromium no matter what the extension said. The stored value stays
 * `YYYY-MM-DD`; only the two visible fields deal in the day-first order.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from './Icon';
import { ACCENT_COLORS, ACCENT_KEYS, accentLabel, isAccentKey } from '@/lib/colors';
import { formatIsoDate, maskIsoDate, parseIsoDate, todayIso } from '@/lib/dates';
import { t } from '@/lib/i18n';
import { STATUS_ORDER, type TreeNode } from '@/lib/types';

export interface NodePropsDrawerProps {
  node: TreeNode;
  /** Labels already used in the workspace, for autocompletion. */
  knownLabels: string[];
  onPatch: (patch: Partial<TreeNode>) => void;
  onClose: () => void;
}

/** A date field that keeps its own draft while the user is still typing. */
function DateField(props: {
  value: string | undefined;
  label: string;
  overdue?: boolean;
  onChange: (value: string | undefined) => void;
}) {
  const { value, label, overdue, onChange } = props;
  const [draft, setDraft] = useState(formatIsoDate(value));
  const [invalid, setInvalid] = useState(false);
  const focused = useRef(false);

  // Adopt an outside change — a Jira sync, a restored backup — unless the field
  // is mid-edit, where overwriting the draft would eat the typed digits.
  useEffect(() => {
    if (focused.current) return;
    setDraft(formatIsoDate(value));
    setInvalid(false);
  }, [value]);

  const commit = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      setDraft('');
      setInvalid(false);
      onChange(undefined);
      return;
    }
    const parsed = parseIsoDate(trimmed);
    setInvalid(parsed === null);
    if (parsed) {
      setDraft(formatIsoDate(parsed));
      onChange(parsed);
    }
  };

  return (
    <input
      className={`props-input props-input--date${overdue ? ' is-overdue' : ''}${
        invalid ? ' is-invalid' : ''
      }`}
      value={draft}
      placeholder={t('props.datePlaceholder')}
      title={invalid ? label : overdue ? t('props.overdue') : label}
      aria-label={label}
      aria-invalid={invalid || undefined}
      inputMode="numeric"
      onFocus={() => {
        focused.current = true;
      }}
      onChange={(event) => setDraft(maskIsoDate(event.target.value))}
      onBlur={(event) => {
        focused.current = false;
        commit(event.target.value);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') {
          setDraft(formatIsoDate(value));
          setInvalid(false);
          event.currentTarget.blur();
        }
      }}
    />
  );
}

export function NodePropsDrawer(props: NodePropsDrawerProps) {
  const { node, knownLabels, onPatch, onClose } = props;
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
      {/*
        Pinning decides what happens when the tab closes, which makes it the most
        consequential switch on a tab row. The 10px lock in the row is the toggle,
        but a glyph does not explain itself; here it is a labelled switch.
      */}
      {node.type === 'tab' && (
        <div className="props-row">
          <span className="props-label">{t('props.pin')}</span>
          <button
            type="button"
            className={`props-segment props-pin${node.lockUrl ? ' is-on' : ''}`}
            aria-pressed={node.lockUrl === true}
            onClick={() => onPatch({ lockUrl: node.lockUrl ? undefined : true })}
          >
            <Icon name={node.lockUrl ? 'lock' : 'unlock'} size={11} />
            {node.lockUrl ? t('props.pinOn') : t('props.pinOff')}
          </button>
        </div>
      )}

      <div className="props-row">
        <span className="props-label">{t('props.status')}</span>
        <div className="props-segments">
          {STATUS_ORDER.map((status) => (
            <button
              key={status}
              type="button"
              className={`props-segment${node.status === status ? ' is-on' : ''}`}
              onClick={() => onPatch({ status: node.status === status ? undefined : status })}
            >
              {t(`status.${status}`)}
            </button>
          ))}
        </div>
      </div>

      <div className="props-row">
        <span className="props-label">{t('props.dates')}</span>
        <div className="props-dates">
          <DateField
            value={node.startDate}
            label={t('props.start')}
            onChange={(value) => onPatch({ startDate: value })}
          />
          <span className="props-dash">→</span>
          <DateField
            value={node.dueDate}
            label={t('props.due')}
            overdue={overdue}
            onChange={(value) => onPatch({ dueDate: value })}
          />
        </div>
      </div>

      <div className="props-row">
        <span className="props-label">{t('props.labels')}</span>
        <div className="props-labels">
          {labels.map((label) => (
            <span key={label} className="props-chip">
              {label}
              <button
                type="button"
                className="props-chip__x"
                title={t('props.removeLabel')}
                onClick={() => removeLabel(label)}
              >
                <Icon name="close" size={9} />
              </button>
            </span>
          ))}
          <input
            className="props-input props-input--label"
            value={labelDraft}
            placeholder={labels.length ? '' : t('props.addLabel')}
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

      {/*
        The palette lives here as well as on the row stripe: the card is where a
        row is described, and reaching for a 3px stripe to colour a task is a
        pixel hunt. Only the node's own hue is shown as selected — a row with no
        colour of its own shows none, rather than pretending the inherited one
        belongs to it.
      */}
      <div className="props-row">
        <span className="props-label">{t('props.accent')}</span>
        <div className="props-swatches">
          {ACCENT_KEYS.map((key) => (
            <button
              key={key}
              type="button"
              className={`props-swatch${node.color === key ? ' is-on' : ''}`}
              style={{ background: ACCENT_COLORS[key] }}
              title={accentLabel(key)}
              aria-label={accentLabel(key)}
              aria-pressed={node.color === key}
              onClick={() => onPatch({ color: node.color === key ? undefined : key })}
            />
          ))}
          <button
            type="button"
            className={`props-swatch props-swatch--clear${isAccentKey(node.color) ? '' : ' is-on'}`}
            title={t('tree.paletteClear')}
            aria-label={t('tree.paletteClear')}
            aria-pressed={!isAccentKey(node.color)}
            onClick={() => onPatch({ color: undefined })}
          >
            <Icon name="close" size={9} />
          </button>
        </div>
      </div>

      <div className="props-row props-row--note">
        <span className="props-label">{t('props.note')}</span>
        <textarea
          className="props-input props-textarea"
          rows={2}
          value={note}
          placeholder={t('props.notePlaceholder')}
          onChange={(event) => commitNote(event.target.value)}
        />
      </div>

      <div className="props-actions">
        <button type="button" className="props-action" onClick={onClose}>
          {t('props.collapse')}
        </button>
      </div>
    </div>
  );
}
