import type { TreeNode } from './types';

/**
 * Media type used for a tree row dragged into a note page.
 *
 * Pragmatic DnD only carries its own private key across documents, so the row
 * also writes a plain payload. A dedicated media type keeps unrelated drags
 * (files, text from other apps) from being treated as tab links.
 */
export const NODE_DRAG_TYPE = 'application/x-structuredtabs-node';

function escapeLabel(text: string): string {
  return text.replace(/([\\[\]])/g, '\\$1').trim();
}

/** Wraps a URL in angle brackets when it contains characters markdown dislikes. */
function escapeUrl(url: string): string {
  const trimmed = url.trim();
  return /[()<>\s]/.test(trimmed) ? `<${trimmed.replace(/[<>]/g, '')}>` : trimmed;
}

export interface DragPayload {
  nodeId: string;
  title: string;
  url?: string;
  type: TreeNode['type'];
}

/** Reads a drag payload, returning null for anything that is not a tree row. */
export function parseDragPayload(raw: string): DragPayload | null {
  try {
    const value = JSON.parse(raw) as Partial<DragPayload>;
    if (typeof value.nodeId !== 'string' || typeof value.title !== 'string') return null;
    if (value.type !== 'tab' && value.type !== 'doc' && value.type !== 'folder') return null;
    return {
      nodeId: value.nodeId,
      title: value.title,
      type: value.type,
      ...(typeof value.url === 'string' ? { url: value.url } : {}),
    };
  } catch {
    return null;
  }
}

/** Markdown for an incoming drag payload, mirroring `markdownForNode`. */
export function markdownForPayload(payload: DragPayload): string | null {
  const label = escapeLabel(payload.title);
  if (payload.type === 'tab') {
    if (!payload.url) return null;
    return `[${label}](${escapeUrl(payload.url)})`;
  }
  if (payload.type === 'doc') return `[[${label}]]`;
  return `- ${label}`;
}

/**
 * A dragged row can land in a note as markdown.
 *
 * Links are the usual case; a folder becomes a bullet item because a folder has
 * no URL to link to. Escaping matters here: a title with a closing bracket or a
 * URL with parentheses would otherwise break the link syntax.
 */
export interface InsertionResult {
  text: string;
  /** Offset just after the inserted text, where the caret should land. */
  caret: number;
}

/** Markdown for one node, or null when the node carries nothing to insert. */
export function markdownForNode(node: TreeNode): string | null {
  const label = escapeLabel(node.customTitle || node.title);
  if (node.type === 'tab') {
    if (!node.url) return null;
    return `[${label}](${escapeUrl(node.url)})`;
  }
  if (node.type === 'doc') return `[[${label}]]`;
  return `- ${label}`;
}

/**
 * Inserts the snippet at the cursor, padding with spaces or newlines so the
 * result stays valid markdown instead of gluing onto the neighbouring word.
 */
export function insertAtCursor(
  content: string,
  cursor: number,
  snippet: string,
): InsertionResult {
  const before = content.slice(0, cursor);
  const after = content.slice(cursor);
  const needsLeading = before.length > 0 && !/[\s(]$/.test(before);
  const needsTrailing = after.length > 0 && !/^[\s.,;:!?)]/.test(after);
  const text = `${needsLeading ? ' ' : ''}${snippet}${needsTrailing ? ' ' : ''}`;
  const next = `${before}${text}${after}`;
  return { text: next, caret: before.length + text.length };
}
