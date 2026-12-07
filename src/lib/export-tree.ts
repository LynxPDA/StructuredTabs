/**
 * The `.md` tree shared by every export.
 *
 * A workspace ZIP, a folder ZIP and a whole-database backup all need the same
 * thing: a folder becomes a directory, a note becomes a `.md` file keeping its
 * body, a tab becomes a `.url` shortcut. Only the root (one branch, one
 * workspace, or all of them) differs, so the walk lives here once.
 */
import { isInternalUrl } from './urls';
import { t } from './i18n';
import type { DocRecord, TreeNode } from './types';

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
 * label containing `#` or a colon does not break the YAML. `parseFrontMatter`
 * reads exactly these keys back, which is what makes export → import a round
 * trip rather than a lossy one.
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
export function extensionFor(type: TreeNode['type']): string {
  if (type === 'doc') return '.md';
  if (type === 'tab') return '.url';
  return '';
}

/** Children of every node in one workspace, sorted the way the tree shows them. */
export function childrenIndex(nodes: TreeNode[]): Map<string | null, TreeNode[]> {
  const children = new Map<string | null, TreeNode[]>();
  for (const node of nodes) {
    const bucket = children.get(node.parentId) ?? [];
    bucket.push(node);
    children.set(node.parentId, bucket);
  }
  for (const bucket of children.values()) {
    bucket.sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
  }
  return children;
}

/** Root rows of a set, in tree order. */
export function uniqueChildren(nodes: TreeNode[]): TreeNode[] {
  return (childrenIndex(nodes).get(null) ?? []).slice();
}

export interface TreeFilesResult {
  /** Archive entries: text is encoded by the caller, folders are empty strings. */
  files: Record<string, string>;
  /** Files that count as content (notes, links and empty-folder placeholders). */
  count: number;
}

/**
 * Renders one subtree as archive paths.
 *
 * `prefix` lets a whole-database export wrap each workspace in a directory of its
 * own without a second implementation.
 */
export function renderTreeFiles(input: {
  root: TreeNode | null;
  /** Root rows when `root` is null, i.e. a whole workspace. */
  roots?: TreeNode[];
  children: Map<string | null, TreeNode[]>;
  docs: Map<string, DocRecord>;
  prefix?: string;
}): TreeFilesResult {
  const { root, roots, children, docs, prefix = '' } = input;
  const files: Record<string, string> = {};
  let count = 0;

  const addLeaf = (node: TreeNode, path: string): boolean => {
    if (node.type === 'doc') {
      const doc = node.docId ? docs.get(node.docId) : undefined;
      const front = frontMatter(node);
      files[`${path}.md`] = front + (doc?.content ?? '');
      return true;
    }
    // `createNode` stores `about:blank` for a tab that had no URL yet; such a
    // placeholder would otherwise become a dead shortcut in the archive.
    const url = node.url;
    if (!url || isInternalUrl(url)) return false;
    files[`${path}.url`] = urlShortcut(url);
    return true;
  };

  const walk = (node: TreeNode, parentPath: string) => {
    const segment = safeName(node.customTitle || node.title);
    const path = parentPath ? `${parentPath}/${segment}` : segment;

    if (node.type !== 'folder') {
      if (addLeaf(node, path)) count += 1;
      return;
    }

    // A folder is a directory only when it has content; an empty one still gets
    // a placeholder note, otherwise the branch would vanish from the archive.
    const kids = children.get(node.id) ?? [];
    if (kids.length === 0) {
      files[`${path}/.gitkeep`] = '';
      count += 1;
      return;
    }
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

  if (root) {
    walk(root, prefix);
  } else {
    const used = new Set<string>();
    for (const kid of roots ?? []) {
      const childSegment = uniqueName(
        used,
        safeName(kid.customTitle || kid.title),
        extensionFor(kid.type),
      );
      walk({ ...kid, title: childSegment }, prefix);
    }
  }

  return { files, count };
}
