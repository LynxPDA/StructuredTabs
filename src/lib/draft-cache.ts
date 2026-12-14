/**
 * A synchronous local copy of a note's newest draft.
 *
 * Saving a note is an IndexedDB transaction, and IndexedDB is asynchronous by
 * nature: `flush()` on `pagehide` only *starts* the write, and a document can
 * die before the commit lands — the last keystrokes go with it. This cache is
 * written synchronously alongside every change, so the newest text always
 * outlives the page that produced it.
 *
 * `localStorage` lives in the browser profile, and every extension page shares
 * it; the cache is never part of a backup — it is crash insurance, not data,
 * and the note itself is in IndexedDB.
 */

export interface CachedDraft {
  content: string;
  at: number;
}

interface DraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const PREFIX = 'structuredtabs-draft:';

/**
 * The page's own `localStorage`. Absent or hostile storage is quietly ignored:
 * tests run as plain Node, and a broken cache must never take the editor down —
 * without it the note is simply as safe as it was before.
 */
function storage(): DraftStorage | null {
  try {
    return (globalThis as { localStorage?: DraftStorage }).localStorage ?? null;
  } catch {
    return null;
  }
}

/** Remembers `content` as the newest draft of this note. Never throws. */
export function writeDraft(docId: string, content: string, at: number = Date.now()): void {
  try {
    storage()?.setItem(PREFIX + docId, JSON.stringify({ content, at } satisfies CachedDraft));
  } catch {
    /* quota or unavailable storage: the note is still in IndexedDB */
  }
}

/** Returns the remembered draft, or null when there is none to trust. */
export function readDraft(docId: string): CachedDraft | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(PREFIX + docId);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const { content, at } = parsed as Record<string, unknown>;
    if (typeof content !== 'string' || typeof at !== 'number') return null;
    return { content, at };
  } catch {
    return null;
  }
}

/** Drops the cache entry unconditionally. Never throws. */
export function clearDraft(docId: string): void {
  try {
    storage()?.removeItem(PREFIX + docId);
  } catch {
    /* nothing to drop */
  }
}

/**
 * Whether a cached draft should replace the stored note on open.
 *
 * Normally the cache wins only when its timestamp is newer than the database
 * commit. Equal timestamps still favour the cache when the texts differ: the
 * cache is written synchronously by the later keystroke, while the commit
 * belongs to an earlier snapshot and may share the same millisecond.
 */
export function isNewerDraft(
  cached: CachedDraft | null,
  stored: { content: string; updatedAt: number },
): boolean {
  if (!cached) return false;
  if (cached.at > stored.updatedAt) return true;
  return cached.at === stored.updatedAt && cached.content !== stored.content;
}

/**
 * Drops the cache once `content` has verifiably reached IndexedDB.
 *
 * A newer keystroke may have replaced the cached text while the write was in
 * flight; that draft must survive, so only an exact match is cleared.
 */
export function clearDraftIfMatches(docId: string, content: string): boolean {
  const cached = readDraft(docId);
  if (!cached || cached.content !== content) return false;
  clearDraft(docId);
  return true;
}
