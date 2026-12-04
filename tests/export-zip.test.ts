/**
 * Folder export. The archive is meant to open in Obsidian, so the layout and the
 * file names matter as much as the bytes: a name Windows rejects makes the whole
 * folder unusable after a sync.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { unzipSync } from 'fflate';
import { db } from '@/lib/db';
import { createNode, updateDocContent } from '@/lib/actions';
import { buildFolderZip, safeName } from '@/lib/export-zip';

const decoder = new TextDecoder();

async function makeWorkspace(): Promise<string> {
  await db.workspaces.put({
    id: 'w',
    name: 'W',
    icon: '',
    order: 'a0',
    createdAt: 0,
    updatedAt: 0,
  });
  return 'w';
}

beforeEach(async () => {
  await Promise.all([db.nodes.clear(), db.workspaces.clear(), db.docs.clear(), db.bindings.clear()]);
  await db.meta.clear();
});

describe('safeName', () => {
  it('replaces characters Windows rejects', () => {
    expect(safeName('a:b/c\\d*e?f"g<h>i|j')).toBe('a b c d e f g h i j');
  });

  it('strips trailing dots and spaces', () => {
    expect(safeName('Отчёт... ')).toBe('Отчёт');
  });

  it('prefixes reserved device names', () => {
    expect(safeName('CON')).toBe('_CON');
    expect(safeName('lpt1')).toBe('_lpt1');
  });

  it('falls back for an empty name', () => {
    expect(safeName('   ')).toBe('Без названия');
  });

  it('keeps cyrillic and emoji intact', () => {
    expect(safeName('Проект 🚀')).toBe('Проект 🚀');
  });
});

describe('buildFolderZip', () => {
  it('mirrors the tree as folders, notes and url shortcuts', async () => {
    const workspaceId = await makeWorkspace();
    const root = await createNode({
      workspaceId,
      parentId: null,
      type: 'folder',
      title: 'Проект',
    });
    const note = await createNode({
      workspaceId,
      parentId: root.id,
      type: 'doc',
      title: 'План',
    });
    if (note.docId) await updateDocContent(note.docId, '# План\n\n- [ ] шаг');
    await createNode({
      workspaceId,
      parentId: root.id,
      type: 'tab',
      title: 'GitHub',
      url: 'https://github.com',
    });

    const { data, files } = await buildFolderZip(root.id);
    expect(files).toBeGreaterThanOrEqual(3);

    const archive = unzipSync(data);
    const names = Object.keys(archive).sort();
    expect(names).toContain('Проект/План.md');
    expect(names).toContain('Проект/GitHub.url');
    expect(decoder.decode(archive['Проект/План.md'])).toContain('- [ ] шаг');
    expect(decoder.decode(archive['Проект/GitHub.url'])).toContain('URL=https://github.com');
  });

  it('exports a note subtree as a single file', async () => {
    const workspaceId = await makeWorkspace();
    const note = await createNode({ workspaceId, parentId: null, type: 'doc', title: 'Один' });
    if (note.docId) await updateDocContent(note.docId, 'тело');

    const { data } = await buildFolderZip(note.id);
    const archive = unzipSync(data);
    expect(Object.keys(archive)).toEqual(['Один.md']);
    expect(decoder.decode(archive['Один.md'] as Uint8Array)).toBe('тело');
  });

  it('does not let same-named siblings overwrite each other', async () => {
    const workspaceId = await makeWorkspace();
    const root = await createNode({ workspaceId, parentId: null, type: 'folder', title: 'Корень' });
    await createNode({ workspaceId, parentId: root.id, type: 'tab', title: 'X', url: 'https://a.dev' });
    await createNode({ workspaceId, parentId: root.id, type: 'tab', title: 'X', url: 'https://b.dev' });

    const { data } = await buildFolderZip(root.id);
    const archive = unzipSync(data);
    const names = Object.keys(archive).filter((name) => name.endsWith('.url')).sort();
    expect(names).toHaveLength(2);
    expect(names[0]).not.toBe(names[1]);
  });

  it('keeps an empty folder visible in the archive', async () => {
    const workspaceId = await makeWorkspace();
    const empty = await createNode({
      workspaceId,
      parentId: null,
      type: 'folder',
      title: 'Пустая',
    });
    const { data } = await buildFolderZip(empty.id);
    expect(Object.keys(unzipSync(data))).toContain('Пустая/.gitkeep');
  });

  it('skips a sleeping tab that has no url', async () => {
    const workspaceId = await makeWorkspace();
    const root = await createNode({ workspaceId, parentId: null, type: 'folder', title: 'F' });
    await createNode({ workspaceId, parentId: root.id, type: 'tab', title: 'Без ссылки' });
    const { data } = await buildFolderZip(root.id);
    expect(Object.keys(unzipSync(data)).some((name) => name.endsWith('.url'))).toBe(false);
  });
});
