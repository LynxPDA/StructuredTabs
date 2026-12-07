/**
 * URLs that belong to the browser itself rather than to the user's work.
 *
 * The sidebar lists open tabs, and the panel is a tab of its own; without this
 * filter the tree would offer to store the extension page. Export uses the same
 * rule so a placeholder `about:blank` never reaches an archive.
 */
export const INTERNAL_URL =
  /^(?:chrome|moz|safari-web)-extension:\/\/|^(?:about|chrome|devtools|edge):/i;

export function isInternalUrl(url: string | undefined): boolean {
  return !url || INTERNAL_URL.test(url);
}

/**
 * The editor page of a note, opened as a temporary tab.
 *
 * A note is read alongside its page, not instead of it, so its tab is expected
 * to disappear once the user moves on. Recognising it by URL keeps that rule in
 * the background script, which only sees tabs.
 */
export function isEditorUrl(url: string | undefined): boolean {
  return Boolean(url && /\/editor\.html\?docId=/.test(url));
}
