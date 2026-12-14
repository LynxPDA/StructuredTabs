/**
 * Importing a markdown folder. Two things matter and both are pure: the tree
 * shape derived from paths, and the counters each note gets on arrival.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { applyImport, parseFrontMatter, planImport, readDirectoryFiles } from '@/lib/import-folder';

const file = (path: string, content = ''): { path: string; content: string } => ({ path, content });

beforeEach(async () => {
  await Promise.all([db.nodes.clear(), db.workspaces.clear(), db.docs.clear(), db.bindings.clear()]);
  await db.meta.clear();
});

describe('planImport', () => {
  it('creates a folder per path segment', () => {
    const plan = planImport([file('Проект/Подпапка/Заметка.md', '# Привет')]);
    const folders = plan.nodes.filter((node) => node.type === 'folder');
    expect(folders.map((node) => node.title)).toEqual(['Проект', 'Подпапка']);
    expect(plan.notes).toBe(1);
  });

  it('puts a root-level note at the top', () => {
    const plan = planImport([file('Черновик.md', 'x')]);
    expect(plan.nodes).toHaveLength(1);
    expect(plan.nodes[0]?.parentId).toBeNull();
    expect(plan.nodes[0]?.title).toBe('Черновик');
  });

  it('ignores non-markdown files', () => {
    const plan = planImport([file('a/readme.txt', 'x'), file('a/План.md', 'y')]);
    expect(plan.notes).toBe(1);
    expect(plan.nodes.some((node) => node.title === 'readme')).toBe(false);
  });

  it('counts checklist items from the note body', () => {
    const plan = planImport([file('Задачи.md', '- [x] один\n- [ ] два\n- [ ] три')]);
    expect(plan.nodes[0]?.tasksTotal).toBe(3);
    expect(plan.nodes[0]?.tasksDone).toBe(1);
  });

  it('orders siblings ascending and uniquely within each parent', () => {
    const plan = planImport([file('a/A.md'), file('a/B.md'), file('b/C.md')]);
    const parents = new Set(plan.nodes.map((node) => node.parentId));
    for (const parentId of parents) {
      const orders = plan.nodes
        .filter((node) => node.parentId === parentId)
        .map((node) => node.order);
      // Uniqueness is only required among siblings: two different folders may
      // legitimately start at the same fractional key.
      expect(new Set(orders).size).toBe(orders.length);
      expect([...orders].sort()).toEqual(orders);
    }
  });

  it('drops traversal segments instead of walking out of the picked folder', () => {
    const plan = planImport([file('../../etc/passwd.md', 'x')]);
    expect(plan.notes).toBe(1);
    // `..` is discarded, so the note lands under a literal "etc" folder rather
    // than somewhere above the picker's root.
    const folders = plan.nodes.filter((node) => node.type === 'folder');
    expect(folders.map((node) => node.title)).toEqual(['etc']);
    expect(plan.nodes.every((node) => node.title !== '..' && node.title !== '.')).toBe(true);
  });

  it('handles an empty file list', () => {
    const plan = planImport([]);
    expect(plan.notes).toBe(0);
    expect(plan.nodes).toHaveLength(0);
  });

  it('keeps a folder and a same-named note side by side', () => {
    const plan = planImport([file('Проект/Проект.md', 'x')]);
    expect(plan.nodes.filter((node) => node.type === 'folder')).toHaveLength(1);
    expect(plan.nodes.filter((node) => node.type === 'doc')).toHaveLength(1);
  });
});

describe('parseFrontMatter', () => {
  it('reads the block the exporter writes and returns the body untouched', () => {
    const note = '---\nstart: 2026-01-05\ndue: 2026-01-19\nstatus: todo\nlabels: ["a", "b"]\n---\n\n# Тело\n';
    const { body, props } = parseFrontMatter(note);
    expect(props).toEqual({
      startDate: '2026-01-05',
      dueDate: '2026-01-19',
      status: 'todo',
      labels: ['a', 'b'],
    });
    expect(body).toBe('# Тело\n');
  });

  /*
   * A note whose very first line is a horizontal rule is not front matter: the
   * exporter only writes `key: value` lines, and a line without a colon means
   * the block is the note's own text. The old reader swallowed everything up to
   * the second delimiter as a header — the text between the rules simply
   * disappeared on import.
   */
  it('keeps a note whose first line is a horizontal rule whole', () => {
    const note = '---\nJust text\n---\nbody\n';
    const { body, props } = parseFrontMatter(note);
    expect(body).toBe(note);
    expect(props).toEqual({});
  });

  it('treats a delimiter that is not the first line as body', () => {
    const note = 'text\n---\nmore\n';
    expect(parseFrontMatter(note).body).toBe(note);
  });
});

describe('applyImport', () => {
  it('writes a new workspace with linked parents and docs', async () => {
    const plan = planImport([file('Проект/План.md', '# Тело')]);
    const result = await applyImport(plan, 'Импорт');

    expect(result.docs).toBe(1);
    expect(await db.workspaces.count()).toBe(1);
    const nodes = await db.nodes.toArray();
    expect(nodes).toHaveLength(2);
    const folder = nodes.find((node) => node.type === 'folder');
    const note = nodes.find((node) => node.type === 'doc');
    expect(note?.parentId).toBe(folder?.id);
    expect(note?.docId).toBeTruthy();
    const docs = await db.docs.toArray();
    expect(docs[0]?.content).toBe('# Тело');
    // Placeholder ids must never reach the database.
    expect(nodes.every((node) => !node.id.startsWith('folder:') && !node.id.startsWith('note:'))).toBe(
      true,
    );
  });
});

describe('readDirectoryFiles', () => {
  /** Builds the subset of `File` the reader touches. */
  const fakeFile = (name: string, relative: string, content: string) =>
    ({ name, webkitRelativePath: relative, text: async () => content }) as unknown as File;

  it('drops the picked folder name from the path', async () => {
    const files = await readDirectoryFiles([
      fakeFile('План.md', 'МояБаза/Проекты/План.md', 'x'),
    ] as unknown as FileList);
    expect(files[0]?.path).toBe('Проекты/План.md');
  });

  it('keeps the name when the list has no picker prefix', async () => {
    // A FileList assembled without a directory picker has an empty
    // `webkitRelativePath`; the name is already relative in that case.
    const files = await readDirectoryFiles([fakeFile('План.md', '', 'x')] as unknown as FileList);
    expect(files[0]?.path).toBe('План.md');
  });

  /*
   * A real vault is mostly attachments. Reading them only to have `planImport`
   * ignore the extension meant decoding gigabytes of video into strings, so the
   * check happens before the file is opened at all — the counter proves it.
   */
  it('never reads files the planner cannot use', async () => {
    let reads = 0;
    const counting = (name: string, relative: string) =>
      ({
        name,
        webkitRelativePath: relative,
        text: async () => {
          reads += 1;
          return 'x';
        },
      }) as unknown as File;
    const files = await readDirectoryFiles([
      counting('План.md', 'Vault/План.md'),
      counting('photo.png', 'Vault/attachments/photo.png'),
      counting('video.mp4', 'Vault/attachments/video.mp4'),
      counting('Сайт.url', 'Vault/Сайт.url'),
      counting('.gitkeep', 'Vault/Пустая/.gitkeep'),
    ] as unknown as FileList);
    expect(reads).toBe(3);
    expect(files.map((file) => file.path)).toEqual(['План.md', 'Сайт.url', 'Пустая/.gitkeep']);
  });
});
