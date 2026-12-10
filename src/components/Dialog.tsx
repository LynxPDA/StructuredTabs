/**
 * In-panel confirm / prompt dialog.
 *
 * Native `window.confirm`, `alert` and `prompt` are the obvious choice until the
 * user ticks "prevent this page from creating additional dialogs": from then on
 * `confirm` returns false without asking and every destructive action in the
 * panel dies silently. An extension page cannot opt out of that, so the ask has
 * to render in the DOM.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { t } from '@/lib/i18n';

export interface ConfirmRequest {
  kind: 'confirm';
  title: string;
  message?: string;
  confirmLabel?: string;
  /** Paints the confirm button red — used for deletes. */
  danger?: boolean;
}

export interface PromptRequest {
  kind: 'prompt';
  title: string;
  message?: string;
  value?: string;
  confirmLabel?: string;
}

/** One answer of a `choice` dialog. */
export interface ChoiceOption {
  value: string;
  label: string;
  /** Paints the button red. */
  danger?: boolean;
}

/**
 * A question with more than two answers, and no default worth guessing.
 *
 * Detaching a folder is the case this exists for: "keep the rows" and "drop the
 * rows" are both ordinary outcomes of the same click, so a yes/no box would have
 * to call one of them 'cancel' and the user would have to decode which.
 */
export interface ChoiceRequest {
  kind: 'choice';
  title: string;
  message?: string;
  options: ChoiceOption[];
}

export type DialogRequest = ConfirmRequest | PromptRequest | ChoiceRequest;

export interface DialogState {
  /** Asks a yes/no question; resolves false when cancelled. */
  confirm: (request: Omit<ConfirmRequest, 'kind'>) => Promise<boolean>;
  /** Asks for one line of text; resolves null when cancelled. */
  prompt: (request: Omit<PromptRequest, 'kind'>) => Promise<string | null>;
  /** Asks which of several answers applies; resolves null when cancelled. */
  choice: (request: Omit<ChoiceRequest, 'kind'>) => Promise<string | null>;
  /** The pending request, or null when nothing is open. */
  request: DialogRequest | null;
  resolve: (value: boolean | string | null) => void;
}

export function useDialog(): DialogState {
  const [request, setRequest] = useState<DialogRequest | null>(null);
  const settle = useRef<((value: boolean | string | null) => void) | null>(null);

  const open = useCallback((next: DialogRequest): Promise<boolean | string | null> => {
    // A second question replaces the first; the earlier one resolves as
    // cancelled so no caller hangs on a promise that can never be settled.
    settle.current?.(null);
    setRequest(next);
    return new Promise((resolve) => {
      settle.current = resolve;
    });
  }, []);

  const confirm = useCallback(
    async (next: Omit<ConfirmRequest, 'kind'>) =>
      (await open({ ...next, kind: 'confirm' })) === true,
    [open],
  );

  const prompt = useCallback(
    async (next: Omit<PromptRequest, 'kind'>) => {
      const value = await open({ ...next, kind: 'prompt' });
      return typeof value === 'string' ? value : null;
    },
    [open],
  );

  const choice = useCallback(
    async (next: Omit<ChoiceRequest, 'kind'>) => {
      const value = await open({ ...next, kind: 'choice' });
      return typeof value === 'string' ? value : null;
    },
    [open],
  );

  const resolve = useCallback((value: boolean | string | null) => {
    settle.current?.(value);
    settle.current = null;
    setRequest(null);
  }, []);

  return { confirm, prompt, choice, request, resolve };
}

export interface DialogProps {
  request: DialogRequest;
  onResolve: (value: boolean | string | null) => void;
}

export function Dialog({ request, onResolve }: DialogProps) {
  const [draft, setDraft] = useState(request.kind === 'prompt' ? (request.value ?? '') : '');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (request.kind === 'prompt') inputRef.current?.select();
  }, [request]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onResolve(request.kind === 'confirm' ? false : null);
        return;
      }
      if (event.key !== 'Enter') return;
      if (request.kind === 'prompt') {
        event.preventDefault();
        const trimmed = draft.trim();
        if (trimmed) onResolve(trimmed);
        return;
      }
      /*
       * A choice has no default answer: `onResolve(true)` is not one of its values
       * and the caller reads it as a cancellation, so pressing Enter in the detach
       * dialog silently did nothing. The focused button handles the key instead —
       * and it only does when the event is not cancelled, which is why the
       * `preventDefault` above is scoped to prompts.
       */
      if (request.kind === 'choice') return;
      event.preventDefault();
      onResolve(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [draft, onResolve, request]);

  const confirmDisabled = request.kind === 'prompt' && !draft.trim();
  const danger = request.kind === 'confirm' && request.danger === true;

  return (
    <div
      className="modal-backdrop modal-backdrop--dialog"
      onClick={() => onResolve(request.kind === 'confirm' ? false : null)}
    >
      <div
        className="modal modal--dialog"
        role="dialog"
        aria-modal="true"
        aria-label={request.title}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal__title">{request.title}</div>
        {request.message && <p className="modal__text">{request.message}</p>}
        {request.kind === 'prompt' && (
          <input
            ref={inputRef}
            className="props-input"
            value={draft}
            autoFocus
            onChange={(event) => setDraft(event.target.value)}
          />
        )}
        <div className="modal__actions">
          {request.kind === 'choice' ? (
            <>
              {request.options.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={`props-action${option.danger ? ' props-action--danger' : ''}`}
                  onClick={() => onResolve(option.value)}
                >
                  {option.label}
                </button>
              ))}
              <button type="button" className="props-action" onClick={() => onResolve(null)}>
                {t('common.cancel')}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="props-action"
                onClick={() => onResolve(request.kind === 'prompt' ? null : false)}
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className={`props-action${danger ? ' props-action--danger' : ''}`}
                disabled={confirmDisabled}
                onClick={() => onResolve(request.kind === 'prompt' ? draft.trim() : true)}
              >
                {request.confirmLabel ?? t('common.confirm')}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** A transient line of feedback shown above the tree. */
export function Notice({ text, onDismiss }: { text: string | null; onDismiss: () => void }) {
  useEffect(() => {
    if (!text) return;
    const timer = setTimeout(onDismiss, 6000);
    return () => clearTimeout(timer);
  }, [text, onDismiss]);

  if (!text) return null;
  return (
    <div className="notice" role="status">
      <span className="notice__text">{text}</span>
      <button type="button" className="notice__close" onClick={onDismiss} aria-label={t('common.close')}>
        ×
      </button>
    </div>
  );
}
