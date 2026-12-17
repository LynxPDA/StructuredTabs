/**
 * The clipboard fallback.
 *
 * `navigator.clipboard.writeText` is the path that works on a normal extension
 * page; the temporary textarea exists for the cases where the browser refuses
 * or never had the API. Both branches have to be exercised without a real DOM,
 * because the unit suite runs under Node.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyText } from '@/lib/clipboard';

const createdFields: Array<{ value: string; removed: boolean }> = [];

function fakeDocument(execResult: boolean | Error) {
  return {
    body: {
      appendChild: () => undefined,
    },
    createElement: () => {
      const field = {
        value: '',
        removed: false,
        style: {} as Record<string, string>,
        setAttribute: () => undefined,
        select: () => undefined,
        remove() {
          field.removed = true;
        },
      };
      createdFields.push(field as unknown as { value: string; removed: boolean });
      return field;
    },
    execCommand: () => {
      if (execResult instanceof Error) throw execResult;
      return execResult;
    },
  };
}

afterEach(() => {
  createdFields.length = 0;
  vi.unstubAllGlobals();
});

describe('copyText', () => {
  it('uses navigator.clipboard.writeText when it works', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await expect(copyText('https://example.com/')).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith('https://example.com/');
    expect(createdFields).toHaveLength(0);
  });

  it('falls back to execCommand when the API rejects', async () => {
    vi.stubGlobal('navigator', {
      clipboard: { writeText: vi.fn(async () => Promise.reject(new Error('denied'))) },
    });
    vi.stubGlobal('document', fakeDocument(true));
    await expect(copyText('https://example.com/')).resolves.toBe(true);
    expect(createdFields).toHaveLength(1);
    expect(createdFields[0]?.value).toBe('https://example.com/');
    expect(createdFields[0]?.removed).toBe(true);
  });

  it('falls back when there is no clipboard API at all', async () => {
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('document', fakeDocument(true));
    await expect(copyText('mailto:test@example.com')).resolves.toBe(true);
    expect(createdFields).toHaveLength(1);
  });

  it('reports a refusal from execCommand', async () => {
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('document', fakeDocument(false));
    await expect(copyText('https://example.com/')).resolves.toBe(false);
    expect(createdFields[0]?.removed).toBe(true);
  });

  it('reports a throw from execCommand without leaking the field', async () => {
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('document', fakeDocument(new Error('nope')));
    await expect(copyText('https://example.com/')).resolves.toBe(false);
    expect(createdFields[0]?.removed).toBe(true);
  });

  it('does not claim success without a document', async () => {
    vi.stubGlobal('navigator', {});
    await expect(copyText('https://example.com/')).resolves.toBe(false);
  });
});
