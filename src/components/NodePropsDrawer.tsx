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
import { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';
import { CalendarPopover } from './CalendarPopover';
import { ACCENT_COLORS, ACCENT_KEYS, accentLabel, isAccentKey } from '@/lib/colors';
import { formatIsoDate, maskIsoDate, parseIsoDate, todayIso } from '@/lib/dates';
import { t } from '@/lib/i18n';
import { STATUS_ORDER, type TreeNode } from '@/lib/types';

export interface NodePropsDrawerProps {
  node: TreeNode;
  onPatch: (patch: Partial<TreeNode>) => void;
  onClose: () => void;
  /** Opens the folder's JQL dialog; folders only. */
  onConfigureJira?: (node: TreeNode) => void;
  /** Runs a refresh for a folder that mirrors a query. */
  onRefreshJira?: (node: TreeNode) => void;
  /** Detaches the folder from its query, with the usual confirmation. */
  onDetachJira?: (node: TreeNode) => void;
  /** True while this folder's refresh is running. */
  jiraSyncing?: boolean;
}

/** A date field that keeps its own draft while the user is still typing. */
function DateField(props: {
  value: string | undefined;
  label: string;
  overdue?: boolean;
  /**
   * The value came from Jira and cannot be edited here.
   *
   * A field the user could type into would silently lose the edit on the next
   * refresh, so it is rendered as plain text with a caption instead of a control
   * that accepts input and throws it away.
   */
  locked?: boolean;
  onChange: (value: string | undefined) => void;
}) {
  const { value, label, overdue, locked, onChange } = props;
  const [draft, setDraft] = useState(formatIsoDate(value));
  const [invalid, setInvalid] = useState(false);
  const [open, setOpen] = useState(false);
  const focused = useRef(false);
  const pickRef = useRef<HTMLButtonElement>(null);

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
    <div
      className={`props-date${overdue ? ' is-overdue' : ''}${invalid ? ' is-invalid' : ''}${
        locked ? ' is-locked' : ''
      }`}
    >
      {locked ? (
        /*
         * Plain text, not a disabled input: a disabled field is still a field,
         * and the caption is where the reason lives. The calendar button is gone
         * as well, because a picker that refuses every day is worse than none.
         */
        <span
          className="props-input props-input--date props-input--locked"
          title={t('props.fromJira', { label })}
        >
          {formatIsoDate(value) || '\u2014'}
        </span>
      ) : (
        <>
          <input
        className="props-input props-input--date"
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
      {/*
        The button opens its own month grid rather than `input[type=date]`: the
        native control renders in the engine's locale, which put the month first
        on an English Chromium and made the field disagree with the mask.
      */}
      <button
        ref={pickRef}
        type="button"
        className={`props-date__pick${open ? ' is-on' : ''}`}
        title={t('props.calendar')}
        aria-label={t('props.calendar')}
        aria-expanded={open}
        // `preventDefault` keeps focus in the text field, so opening the grid
        // does not fire the blur that commits a half-typed date.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setOpen((current) => !current)}
      >
        <Icon name="calendar" size={11} />
      </button>
        </>
      )}
      {open && (
        <CalendarPopover
          anchor={pickRef.current}
          value={value}
          onPick={(iso) => {
            setDraft(formatIsoDate(iso));
            setInvalid(false);
            onChange(iso);
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

/**
 * The Jira half of a folder's card.
 *
 * A folder that mirrors a query used to keep that fact entirely in its row: the
 * query, the last error and the way to change them were reachable only through a
 * 12px glyph. The card is where a row is described, so the query belongs here —
 * and it is also the answer to "what is this folder actually showing".
 */
function JiraSection(props: {
  node: TreeNode;
  onConfigure?: (node: TreeNode) => void;
  onRefresh?: (node: TreeNode) => void;
  onDetach?: (node: TreeNode) => void;
  syncing?: boolean;
}) {
  const { node, onConfigure, onRefresh, onDetach, syncing } = props;
  const config = node.jira;
  if (!onConfigure) return null;

  return (
    <div className="props-row props-row--jira">
      <span className="props-label">{t('props.jira')}</span>
      <div className="props-jira">
        {config ? (
          <>
            <code className="props-jira__query" title={config.jql}>
              {config.jql}
            </code>
            {config.lastError ? (
              <span className="props-jira__error">{config.lastError}</span>
            ) : null}
            <div className="props-jira__actions">
              <button
                type="button"
                className="props-action"
                disabled={syncing}
                onClick={() => onRefresh?.(node)}
              >
                {syncing ? t('tree.jiraSyncing') : t('tree.jiraRefresh')}
              </button>
              <button type="button" className="props-action" onClick={() => onConfigure(node)}>
                {t('props.jiraEdit')}
              </button>
              <button
                type="button"
                className="props-action props-action--danger"
                onClick={() => onDetach?.(node)}
              >
                {t('jira.detach')}
              </button>
            </div>
          </>
        ) : (
          <button type="button" className="props-action" onClick={() => onConfigure(node)}>
            {t('tree.jiraConfigure')}
          </button>
        )}
      </div>
    </div>
  );
}

export function NodePropsDrawer(props: NodePropsDrawerProps) {
  const {
    node,
    onPatch,
    onClose,
    onConfigureJira,
    onRefreshJira,
    onDetachJira,
    jiraSyncing,
  } = props;
  const [note, setNote] = useState(node.inlineNote ?? '');
  const noteTimer = useRef<number | null>(null);
  /** The text a pending debounce is holding; `null` when nothing is in flight. */
  const pendingNote = useRef<string | null>(null);

  // A different row reuses this component; reset the drafts with it.
  useEffect(() => {
    setNote(node.inlineNote ?? '');
    pendingNote.current = null;
  }, [node.id, node.inlineNote]);

  /*
   * The debounce used to be dropped on unmount along with its timer, so closing
   * the card — or opening the card of another row — within 300ms of typing lost
   * the last characters without a trace.
   */
  useEffect(
    () => () => {
      if (noteTimer.current !== null) window.clearTimeout(noteTimer.current);
      const pending = pendingNote.current;
      pendingNote.current = null;
      if (pending !== null) onPatch({ inlineNote: pending.trim() ? pending : undefined });
    },
    [onPatch],
  );

  const overdue = Boolean(
    node.dueDate && node.dueDate < todayIso() && node.status !== 'done',
  );

  const flushNote = (value: string) => {
    if (noteTimer.current !== null) window.clearTimeout(noteTimer.current);
    noteTimer.current = null;
    pendingNote.current = null;
    onPatch({ inlineNote: value.trim() ? value : undefined });
  };

  const commitNote = (value: string) => {
    setNote(value);
    pendingNote.current = value;
    if (noteTimer.current !== null) window.clearTimeout(noteTimer.current);
    noteTimer.current = window.setTimeout(() => {
      noteTimer.current = null;
      pendingNote.current = null;
      onPatch({ inlineNote: value.trim() ? value : undefined });
    }, 300);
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
        {/*
          A synced issue follows Jira: its status is the board's, and a local
          override would either be overwritten by the next refresh or quietly
          disagree with where the work actually is. The row shows the same four
          dots as its neighbours, with the real Jira status named beside them.
        */}
        {node.jiraIssue ? (
          <div className="props-segments props-segments--locked">
            {/*
              The dot beside the label is the same colour the row shows, so the
              card and the tree agree. `props-segment--<status>` was a class with
              no rule behind it; `props-dot--<status>` is the one that exists.
            */}
            <span className="props-segment props-segment--locked">
              <span
                className={`props-dot props-dot--${node.status ?? 'todo'}`}
                aria-hidden="true"
              />
              {node.status ? t(`status.${node.status}`) : t('status.todo')}
            </span>
            {node.jiraIssue.remoteStatusName && (
              <span
                className="props-jira__status"
                title={t('props.statusFromJira', { status: node.jiraIssue.remoteStatusName })}
              >
                {node.jiraIssue.remoteStatusName}
              </span>
            )}
          </div>
        ) : (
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
        )}
      </div>

      <div className="props-row">
        <span className="props-label">{t('props.dates')}</span>
        <div className="props-dates">
          <DateField
            value={node.startDate}
            label={t('props.start')}
            locked={node.jiraIssue?.syncedStartDate === true}
            onChange={(value) => onPatch({ startDate: value })}
          />
          <span className="props-dash">→</span>
          <DateField
            value={node.dueDate}
            label={t('props.due')}
            overdue={overdue}
            locked={node.jiraIssue?.syncedDueDate === true}
            onChange={(value) => onPatch({ dueDate: value })}
          />
        </div>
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
          onBlur={(event) => flushNote(event.target.value)}
        />
      </div>

      {node.type === 'folder' && (
        <JiraSection
          node={node}
          onConfigure={onConfigureJira}
          onRefresh={onRefreshJira}
          onDetach={onDetachJira}
          syncing={jiraSyncing}
        />
      )}

      <div className="props-actions">
        <button type="button" className="props-action" onClick={onClose}>
          {t('props.collapse')}
        </button>
      </div>
    </div>
  );
}
