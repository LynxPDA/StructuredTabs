/**
 * The draft cache exists for one moment in a note's life: the page closed while
 * a save was in flight. That contract is fully testable without a browser —
 * the cache must be synchronous, survive broken storage politely, and stay out
 * of the way when there is nothing newer than the database.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  clearDraft,
  clearDraftIfMatches,
  isNewerDraft,
  readDraft,
  writeDraft,
} from '@/lib/draft-cache';

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  keys(): string[] {
    return [...this.map.keys()];
  }
}

let store: MemoryStorage;

beforeEach(() => {
  store = new MemoryStorage();
  (globalThis as { localStorage?: unknown }).localStorage = store;
});

afterEach(() => {
  delete (globalThis as { localStorage?: unknown }).localStorage;
});

describe('draft cache', () => {
  it('round-trips the newest draft for one note', () => {
    writeDraft('doc-1', '# План\n', 1000);
    expect(readDraft('doc-1')).toEqual({ content: '# План\n', at: 1000 });
  });

  it('keeps the newest write when both arrive for the same note', () => {
    writeDraft('doc-1', 'old', 1);
    writeDraft('doc-1', 'new', 2);
    expect(readDraft('doc-1')).toEqual({ content: 'new', at: 2 });
  });

  it('keeps notes apart by id', () => {
    writeDraft('doc-1', 'first', 1);
    writeDraft('doc-2', 'second', 2);
    expect(readDraft('doc-1')?.content).toBe('first');
    expect(readDraft('doc-2')?.content).toBe('second');
  });

  it('reports nothing after clearing', () => {
    writeDraft('doc-1', 'text', 1);
    clearDraft('doc-1');
    expect(readDraft('doc-1')).toBeNull();
  });

  it('reports nothing for an unknown note', () => {
    expect(readDraft('nobody')).toBeNull();
  });

  it('ignores a cached value it cannot trust', () => {
    store.setItem('structuredtabs-draft:doc-1', 'not json at all');
    expect(readDraft('doc-1')).toBeNull();
    store.setItem('structuredtabs-draft:doc-2', JSON.stringify({ content: 5, at: 1 }));
    expect(readDraft('doc-2')).toBeNull();
    store.setItem('structuredtabs-draft:doc-3', JSON.stringify({ content: 'ok' }));
    expect(readDraft('doc-3')).toBeNull();
  });

  it('does not throw when the storage is absent or hostile', () => {
    delete (globalThis as { localStorage?: unknown }).localStorage;
    expect(() => writeDraft('doc-1', 'text', 1)).not.toThrow();
    expect(readDraft('doc-1')).toBeNull();
    expect(() => clearDraft('doc-1')).not.toThrow();

    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem(): string | null {
        throw new Error('storage disabled');
      },
      setItem(): void {
        throw new Error('quota');
      },
      removeItem(): void {
        throw new Error('nope');
      },
    };
    expect(() => writeDraft('doc-1', 'text', 1)).not.toThrow();
    expect(readDraft('doc-1')).toBeNull();
    expect(() => clearDraft('doc-1')).not.toThrow();
  });

  it('stores the draft under a prefixed key, away from app data', () => {
    writeDraft('doc-1', 'text', 1);
    expect([...store.keys()]).toEqual(['structuredtabs-draft:doc-1']);
  });
});

describe('choosing and clearing a draft', () => {
  it('restores a cache newer than the stored note', () => {
    expect(isNewerDraft({ content: 'typed', at: 200 }, { content: 'saved', updatedAt: 100 })).toBe(
      true,
    );
  });

  it('ignores an older cache and an empty one', () => {
    expect(isNewerDraft({ content: 'stale', at: 100 }, { content: 'saved', updatedAt: 200 })).toBe(
      false,
    );
    expect(isNewerDraft(null, { content: 'saved', updatedAt: 200 })).toBe(false);
  });

  it('prefers a differing cache written in the same millisecond', () => {
    expect(isNewerDraft({ content: 'typed', at: 100 }, { content: 'saved', updatedAt: 100 })).toBe(
      true,
    );
    expect(isNewerDraft({ content: 'saved', at: 100 }, { content: 'saved', updatedAt: 100 })).toBe(
      false,
    );
  });

  it('clears only when the cache still holds the saved text', () => {
    writeDraft('doc-1', 'saved', 100);
    expect(clearDraftIfMatches('doc-1', 'saved')).toBe(true);
    expect(readDraft('doc-1')).toBeNull();

    writeDraft('doc-1', 'typed later', 200);
    expect(clearDraftIfMatches('doc-1', 'saved')).toBe(false);
    expect(readDraft('doc-1')?.content).toBe('typed later');
    expect(clearDraftIfMatches('doc-1', 'typed later')).toBe(true);
    expect(clearDraftIfMatches('doc-1', 'anything')).toBe(false);
  });
});
