/**
 * Folder export for an Obsidian vault.
 *
 * The layout mirrors the tree: a folder becomes a directory, a note becomes a
 * `.md` file keeping its body, and a tab becomes a `.url` shortcut so links are
 * not lost. File names are sanitised for Windows, which is stricter than POSIX
 * about `:`, `?`, `*` and friends.
 */
import { zipSync, type Zippable } from 'fflate';
import { db } from './db';
import { isInternalUrl } from './urls';
import { t } from './i18n';
import type { TreeNode } from './types';

/** Characters Windows rejects in a file name, plus control codes. */
// eslint-disable-next-line no-control-regex
const ILLEGAL = /[<>:"/\\|?*\u0000-\u001f]/g;

/** Keeps a path segment usable on every platform without losing readability. */
export function safeName(raw: string, fallback = t('common.untitled')): string {
  const cleaned = raw.replace(ILLEGAL, ' ').replace(/\s+/g, ' ').trim();
  // Reserved names silently fail on Windows even with an extension.
  const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
  const base = cleaned.length ? cleaned : fallback;
  const name = reserved.test(base) ? `_${base}` : base;
  // Trailing dots and spaces are stripped by Windows, which breaks paths.
  return name.replace(/[. ]+$/, '').slice(0, 120) || fallback;
}

/** Keeps two siblings from overwriting each other: "A", "A (2)", "A (3)". */
function uniqueName(used: Set<string>, desired: string, extension = ''): string {
  const key = (base: string) => `${base.toLowerCase()}${extension.toLowerCase()}`;
  if (!used.has(key(desired))) {
    used.add(key(desired));
    return desired;
  }
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${desired} (${i})`;
    if (!used.has(key(candidate))) {
      used.add(key(candidate));
      return candidate;
    }
  }
  used.add(key(`${desired} (${Date.now()})`));
  return `${desired} (${Date.now()})`;
}

/**
 * YAML front matter for properties Obsidian understands.
 *
 * Written only when the node actually carries properties: an empty block would
 * show up as noise at the top of every exported note. Values are quoted so a
 * label containing `#` or a colon does not break the YAML.
 */
export function frontMatter(node: TreeNode): string {
  const lines: string[] = [];
  if (node.startDate) lines.push(`start: ${node.startDate}`);
  if (node.dueDate) lines.push(`due: ${node.dueDate}`);
  if (node.status) lines.push(`status: ${node.status}`);
  if (node.labels?.length) {
    lines.push(`labels: [${node.labels.map((label) => JSON.stringify(label)).join(', ')}]`);
  }
  if (!lines.length) return '';
  return ['---', ...lines, '---', '', ''].join('\n');
}

function urlShortcut(url: string): string {
  return `[InternetShortcut]\r\nURL=${url}\r\n`;
}

/** Extension a node gets in the archive; folders have none. */
function extensionFor(type: TreeNode['type']): string {
  if (type === 'doc') return '.md';
  if (type === 'tab') return '.url';
  return '';
}

export interface ZipExport {
  /** Archive bytes, ready for a download. */
  data: Uint8Array;
  /** Number of notes and links inside the archive. */
  files: number;
}

/** Builds an archive from one node and everything below it. */
export async function buildFolderZip(nodeId: string): Promise<ZipExport> {
  const root = await db.nodes.get(nodeId);
  if (!root) throw new Error(t('export.nodeMissing'));

  const all = await db.nodes.where('workspaceId').equals(root.workspaceId).toArray();
  const childrenOf = new Map<string | null, TreeNode[]>();
  for (const node of all) {
    const bucket = childrenOf.get(node.parentId) ?? [];
    bucket.push(node);
    childrenOf.set(node.parentId, bucket);
  }
  for (const bucket of childrenOf.values()) {
    bucket.sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
  }

  const docRows = await db.docs.where('workspaceId').equals(root.workspaceId).toArray();
  const docs = new Map(docRows.map((doc) => [doc.id, doc]));

  const files: Zippable = {};
  let count = 0;
  const encoder = new TextEncoder();

  /** Adds a leaf node; returns false when the node holds nothing exportable. */
  const addLeaf = (node: TreeNode, path: string): boolean => {
    if (node.type === 'doc') {
      const doc = node.docId ? docs.get(node.docId) : undefined;
      const front = frontMatter(node);
      files[`${path}.md`] = encoder.encode(front + (doc?.content ?? ''));
      return true;
    }
    // `createNode` stores `about:blank` for a tab that had no URL yet; such a
    // placeholder would otherwise become a dead shortcut in the archive.
    const url = node.url;
    if (!url || isInternalUrl(url)) return false;
    files[`${path}.url`] = encoder.encode(urlShortcut(url));
    return true;
  };

  const walk = (node: TreeNode, prefix: string) => {
    const segment = safeName(node.customTitle || node.title);
    const path = prefix ? `${prefix}/${segment}` : segment;

    if (node.type !== 'folder') {
      if (addLeaf(node, path)) count += 1;
      return;
    }

    // A folder is a directory only when it has content; an empty one still gets
    // a placeholder note, otherwise the branch would vanish from the archive.
    const kids = childrenOf.get(node.id) ?? [];
    if (kids.length === 0) {
      files[`${path}/.gitkeep`] = encoder.encode('');
      count += 1;
      return;
    }
    files[`${path}/`] = new Uint8Array(0);
    count += 1;
    // Siblings in the same directory must not collide, so names are tracked per folder.
    const used = new Set<string>();
    for (const kid of kids) {
      const childSegment = uniqueName(
        used,
        safeName(kid.customTitle || kid.title),
        extensionFor(kid.type),
      );
      walk({ ...kid, title: childSegment }, path);
    }
  };

  walk(root, '');
  const data = zipSync(files, { level: 6 });
  return { data, files: count };
}
