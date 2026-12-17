/**
 * Copies text to the system clipboard.
 *
 * Returns `true` when the browser accepted the text and `false` when it did not.
 * `navigator.clipboard.writeText` is the primary path: on Chromium and on a
 * Firefox extension page it works straight from a click without any manifest
 * permission. Where it is unavailable or rejected — an older Firefox without
 * transient activation, a page without focus — the `execCommand('copy')`
 * fallback still works inside a user-gesture handler.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    const clipboard = globalThis.navigator?.clipboard;
    if (clipboard) {
      await clipboard.writeText(text);
      return true;
    }
  } catch {
    // Denied or unavailable: fall through to the deprecated path.
  }
  if (typeof document === 'undefined' || !document.body) return false;
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.position = 'fixed';
  field.style.opacity = '0';
  field.style.pointerEvents = 'none';
  document.body.appendChild(field);
  try {
    field.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
  }
}
