/**
 * Backup and restore. These guard the destructive path: a restore replaces the
 * whole database, so a malformed file must be rejected before anything is
 * written, and a valid one must round-trip losslessly.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { db, newOrder } from '@/lib/db';
import { createNode, updateDocContent } from '@/lib/actions';
import { createBackup, parseBackup, restoreBackup, BACKUP_VERSION } from '@/lib/backup';

async function makeWorkspace(name = 'Test'): Promise<string> {
  const id = `ws-${Math.random().toString(36).slice(2)}`;
  await db.workspaces.put({
    id,
    name,
    icon: '',
    order: newOrder(null, null),
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  return id;
}

beforeEach(async () => {
  await Promise.all([db.nodes.clear(), db.workspaces.clear(), db.docs.clear(), db.bindings.clear()]);
  await db.meta.clear();
});

describe('createBackup', () => {
  it('collects workspaces, nodes and note bodies', async () => {
    const workspaceId = await makeWorkspace();
    const folder = await createNode({
      workspaceId,
      parentId: null,
      type: 'folder',
      title: 'Папка',
    });
    const doc = await createNode({
      workspaceId,
      parentId: folder.id,
      type: 'doc',
      title: 'Заметка.md',
    });
    if (doc.docId) await updateDocContent(doc.docId, '# Привет\n\n- [x] готово');

    const backup = await createBackup();
    expect(backup.format).toBe('structuredtabs-backup');
    expect(backup.version).toBe(BACKUP_VERSION);
    expect(backup.workspaces).toHaveLength(1);
    expect(backup.nodes).toHaveLength(2);
    expect(backup.docs).toHaveLength(1);
    expect(backup.docs[0]?.content).toContain('готово');
    // Runtime bindings are machine-specific and must not travel in a backup.
    expect(backup).not.toHaveProperty('bindings');
  });
});

describe('parseBackup', () => {
  const valid = {
    format: 'structuredtabs-backup',
    version: 1,
    exportedAt: '2024-01-01T00:00:00.000Z',
    workspaces: [{ id: 'w1', name: 'W', icon: '', order: 'a0' }],
    nodes: [
      { id: 'n1', workspaceId: 'w1', parentId: null, type: 'folder' },
      { id: 'n2', workspaceId: 'w1', parentId: 'n1', type: 'tab' },
    ],
    docs: [{ id: 'd1', workspaceId: 'w1', title: 'A', content: 'x' }],
  };

  it('accepts a well-formed file', () => {
    expect(parseBackup(valid).nodes).toHaveLength(2);
  });

  /*
   * The colour read from Jira is display-only and optional, so a file written
   * before it existed still parses: bumping the format version for a cosmetic
   * field would reject every older backup for no reason.
   */
  it('reads a synced row written before status colours existed', () => {
    const older = {
      ...valid,
      nodes: [
        ...valid.nodes,
        {
          id: 'n3',
          workspaceId: 'w1',
          parentId: 'n1',
          type: 'tab',
          jiraIssue: { key: 'AT-1', folderNodeId: 'n1', remoteStatusName: 'To Do' },
        },
      ],
    };
    const parsed = parseBackup(older);
    expect(parsed.nodes.find((node) => node.id === 'n3')?.jiraIssue?.remoteStatusName).toBe('To Do');
    expect(parsed.nodes.find((node) => node.id === 'n3')?.jiraIssue?.remoteStatusColor).toBeUndefined();
  });

  /*
   * Version 2 removed the Firefox container ids. A file written by version 1
   * carries them on workspaces and on tab rows; the fields are dropped on read so
   * nothing downstream has to know they once existed. Dropping a field is exactly
   * the case the format version exists for — a new optional field would not move
   * it.
   */
  it('drops the container ids a version 1 file still carries', () => {
    const older = {
      ...valid,
      version: 1,
      workspaces: [{ ...valid.workspaces[0], cookieStoreId: 'firefox-container-1' }],
      nodes: [
        { ...valid.nodes[0] },
        { ...valid.nodes[1], cookieStoreId: 'firefox-container-2' },
      ],
    };
    const parsed = parseBackup(older);
    expect(parsed.workspaces[0]).not.toHaveProperty('cookieStoreId');
    expect(parsed.nodes[1]).not.toHaveProperty('cookieStoreId');
    // Everything else survives untouched.
    expect(parsed.workspaces[0]?.name).toBe('W');
    expect(parsed.nodes).toHaveLength(2);
  });

  it('keeps a status colour through a round trip', async () => {
    const workspaceId = await makeWorkspace();
    const node = await createNode({
      workspaceId,
      parentId: null,
      type: 'tab',
      title: 'AT-1',
    });
    await db.nodes.update(node.id, {
      status: 'in_progress',
      jiraIssue: { key: 'AT-1', folderNodeId: node.id, remoteStatusColor: 'yellow' },
    });

    const backup = await createBackup();
    const saved = backup.nodes.find((row) => row.id === node.id)?.jiraIssue;
    expect(saved?.remoteStatusColor).toBe('yellow');

    // And back again: a restore replaces the database, so the colour has to
    // survive the write, not merely the read.
    await restoreBackup(parseBackup(JSON.parse(JSON.stringify(backup))));
    expect((await db.nodes.get(node.id))?.jiraIssue?.remoteStatusColor).toBe('yellow');
  });

  it('rejects a non-object', () => {
    expect(() => parseBackup('nope')).toThrow(/объект/);
    expect(() => parseBackup(null)).toThrow(/объект/);
  });

  it('rejects a foreign file', () => {
    expect(() => parseBackup({ format: 'something-else' })).toThrow(/формат/);
  });

  it('rejects a file from a newer version', () => {
    expect(() => parseBackup({ ...valid, version: BACKUP_VERSION + 1 })).toThrow(/более новой/);
  });

  it('rejects missing arrays instead of silently wiping data', () => {
    expect(() => parseBackup({ format: 'structuredtabs-backup', version: 1 })).toThrow(
      /нет списка/,
    );
  });

  it('rejects a node pointing at an unknown workspace', () => {
    const broken = { ...valid, nodes: [{ ...valid.nodes[0], workspaceId: 'ghost' }] };
    expect(() => parseBackup(broken)).toThrow(/несуществующее пространство/);
  });

  it('rejects a node pointing at a missing parent', () => {
    const broken = {
      ...valid,
      nodes: [{ ...valid.nodes[0], parentId: 'ghost' }],
    };
    expect(() => parseBackup(broken)).toThrow(/несуществующего родителя/);
  });

  /*
   * A loop passes every existence check — both rows are in the file, both parent
   * links resolve — and then hangs the panel, which walks parents to compute the
   * subtree totals. Only an explicit cycle check can catch it.
   */
  it('rejects a closed loop of parents', () => {
    const broken = {
      ...valid,
      nodes: [
        { ...valid.nodes[0], id: 'a', parentId: 'b' },
        { ...valid.nodes[0], id: 'b', parentId: 'a' },
      ],
    };
    expect(() => parseBackup(broken)).toThrow(/замкнутый круг/);
  });

  it('rejects a row that is its own parent', () => {
    const broken = { ...valid, nodes: [{ ...valid.nodes[0], id: 'self', parentId: 'self' }] };
    expect(() => parseBackup(broken)).toThrow(/замкнутый круг/);
  });

  it('rejects a doc without content', () => {
    const broken = { ...valid, docs: [{ id: 'd1', workspaceId: 'w1' }] };
    expect(() => parseBackup(broken)).toThrow(/заметка/);
  });
});

describe('restoreBackup', () => {
  it('replaces the database and marks restored tabs as sleeping', async () => {
    const oldWorkspace = await makeWorkspace('Old');
    await createNode({ workspaceId: oldWorkspace, parentId: null, type: 'tab', title: 'Old tab' });

    const file = parseBackup({
      format: 'structuredtabs-backup',
      version: 1,
      exportedAt: '',
      workspaces: [
        {
          id: 'w2',
          name: 'Restored',
          icon: '',
          order: 'a0',
          createdAt: 0,
          updatedAt: 0,
        },
      ],
      nodes: [
        {
          id: 'r1',
          workspaceId: 'w2',
          parentId: null,
          type: 'tab',
          order: 'a0',
          title: 'PR',
          url: 'https://example.com/',
          tabState: 'active',
          collapsed: false,
          createdAt: 0,
          updatedAt: 0,
        },
      ],
      docs: [],
    });

    const result = await restoreBackup(file);

    expect(result).toEqual({ workspaces: 1, nodes: 1, docs: 0 });
    expect(await db.workspaces.toArray()).toHaveLength(1);
    expect((await db.workspaces.toArray())[0]?.name).toBe('Restored');
    // No browser tab is bound after a restore, so the node must not claim one.
    expect((await db.nodes.get('r1'))?.tabState).toBe('saved');
    const settings = await db.meta.get('settings');
    expect((settings?.value as { activeWorkspaceId?: string })?.activeWorkspaceId).toBe('w2');
  });

  it('drops a legacy tabState from restored non-tab rows', async () => {
    const file = parseBackup({
      format: 'structuredtabs-backup',
      version: 1,
      exportedAt: '',
      workspaces: [
        {
          id: 'w2',
          name: 'Restored',
          icon: '',
          order: 'a0',
          createdAt: 0,
          updatedAt: 0,
        },
      ],
      nodes: [
        {
          id: 'd1',
          workspaceId: 'w2',
          parentId: null,
          type: 'doc',
          order: 'a0',
          title: 'Note.md',
          docId: 'note-1',
          tabState: 'discarded',
          collapsed: false,
          createdAt: 0,
          updatedAt: 0,
        },
      ],
      docs: [{ id: 'note-1', workspaceId: 'w2', title: 'Note.md', content: '# Body', updatedAt: 0 }],
    });

    await restoreBackup(file);

    const restored = await db.nodes.get('d1');
    expect(restored?.type).toBe('doc');
    expect(restored?.tabState).toBeUndefined();
  });

  it('round-trips note text unchanged', async () => {
    const workspaceId = await makeWorkspace();
    const doc = await createNode({
      workspaceId,
      parentId: null,
      type: 'doc',
      title: 'Текст.md',
    });
    const body = '# Заголовок\n\n- [ ] один\n- [x] два\n\n> цитата';
    if (doc.docId) await updateDocContent(doc.docId, body);

    const backup = await createBackup();
    await db.docs.clear();
    await restoreBackup(parseBackup(JSON.parse(JSON.stringify(backup))));

    const restored = await db.docs.toArray();
    expect(restored).toHaveLength(1);
    expect(restored[0]?.content).toBe(body);
  });
});
