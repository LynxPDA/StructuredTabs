/**
 * Seeds a demo workspace through raw IndexedDB.
 *
 * Runs after the app booted, so the schema already exists: opening IDB without a
 * version number avoids fighting Dexie's own version counter. Kept in its own
 * module so the screenshot and e2e scripts can share it without executing the
 * screenshot pipeline as an import side effect.
 *
 * `language` decides the titles, note bodies and the stored interface language,
 * because the screenshots are published on the README next to English prose.
 * Omitted (the e2e suites pass nothing), nothing about the language is written
 * and the browser locale decides, which is what those tests assert against.
 */
export async function seed(page, language) {
  const demo = language === 'en' ? ENGLISH : RUSSIAN;

  return page.evaluate(async ({ demo, language }) => {
    const open = () =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open('structuredtabs');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });

    const put = (db, store, rows) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(store, 'readwrite');
        for (const row of rows) tx.objectStore(store).put(row);
        tx.oncomplete = () => resolve(undefined);
        tx.onerror = () => reject(tx.error);
      });

    const clear = (db, store) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(store, 'readwrite');
        tx.objectStore(store).clear();
        tx.oncomplete = () => resolve(undefined);
        tx.onerror = () => reject(tx.error);
      });

    const db = await open();
    for (const store of ['nodes', 'docs', 'workspaces', 'bindings']) await clear(db, store);

    const now = Date.now();
    const ws = {
      id: 'ws-demo',
      name: demo.workspace,
      icon: '💼',
      order: 'a0',
      createdAt: now,
      updatedAt: now,
    };

    const node = (over) => ({
      id: over.id,
      workspaceId: 'ws-demo',
      parentId: over.parentId ?? null,
      type: over.type,
      order: over.order,
      title: over.title,
      collapsed: over.collapsed ?? false,
      status: over.status,
      url: over.url,
      favIconUrl: undefined,
      tabState: over.tabState,
      lockUrl: over.lockUrl,
      color: over.color,
      docId: over.docId,
      tasksTotal: over.tasksTotal,
      tasksDone: over.tasksDone,
      createdAt: now,
      updatedAt: now,
      lastAccessedAt: now,
    });

    const id = demo.ids;
    const nodes = [
      node({ id: id.project, type: 'folder', order: 'a0', title: demo.titles.project, status: 'in_progress', color: 'blue' }),
      node({ id: id.spec, type: 'tab', parentId: id.project, order: 'a0', title: demo.titles.spec, url: 'https://example.com/atlas/spec', tabState: 'active' }),
      node({ id: id.repo, type: 'tab', parentId: id.project, order: 'a1', title: demo.titles.repo, url: 'https://github.com/example/atlas', tabState: 'active', lockUrl: true }),
      node({ id: id.plan, type: 'doc', parentId: id.project, order: 'a2', title: demo.titles.plan, docId: 'd-plan', tasksTotal: 4, tasksDone: 2 }),
      node({ id: id.research, type: 'folder', parentId: id.project, order: 'a3', title: demo.titles.research, collapsed: false }),
      node({ id: id.mdn, type: 'tab', parentId: id.research, order: 'a0', title: demo.titles.mdn, url: 'https://developer.mozilla.org/docs/Mozilla/Add-ons/WebExtensions/API/tabs', tabState: 'saved' }),
      node({ id: id.figma, type: 'tab', parentId: id.research, order: 'a1', title: demo.titles.figma, url: 'https://figma.com/file/demo', tabState: 'saved' }),
      node({ id: id.later, type: 'folder', order: 'a1', title: demo.titles.later, status: 'todo' }),
      node({ id: id.article, type: 'tab', parentId: id.later, order: 'a0', title: demo.titles.article, url: 'https://example.com/idb', tabState: 'discarded' }),
      node({ id: id.ideas, type: 'doc', order: 'a2', title: demo.titles.ideas, docId: 'd-ideas', tasksTotal: 1, tasksDone: 0, color: 'amber' }),
    ];

    const docs = [
      { id: 'd-plan', workspaceId: 'ws-demo', title: demo.titles.plan, content: demo.planNote, updatedAt: now },
      { id: 'd-ideas', workspaceId: 'ws-demo', title: demo.titles.ideas, content: demo.ideasNote, updatedAt: now },
    ];

    await put(db, 'workspaces', [ws]);
    await put(db, 'nodes', nodes);
    await put(db, 'docs', docs);

    /*
     * The panel resolves `auto` from the browser locale and an explicit choice
     * from here, so writing it is what makes a screenshot run independent of the
     * machine it ran on — and it is also the path a user takes by picking a
     * language in the menu.
     */
    if (language) {
      const read = () =>
        new Promise((resolve, reject) => {
          const req = db.transaction('meta').objectStore('meta').get('settings');
          req.onsuccess = () => resolve(req.result?.value ?? {});
          req.onerror = () => reject(req.error);
        });
      const settings = await read();
      await put(db, 'meta', [{ key: 'settings', value: { ...settings, language } }]);
    }

    db.close();
    return nodes.length;
  }, { demo, language });
}

/**
 * The two sets differ in prose only. Node ids are shared so that e2e scripts can
 * address rows by id regardless of which language produced them.
 */
const IDS = {
  project: 'n-proj',
  spec: 'n-spec',
  repo: 'n-repo',
  plan: 'n-plan',
  research: 'n-research',
  mdn: 'n-mdn',
  figma: 'n-figma',
  later: 'n-later',
  article: 'n-article',
  ideas: 'n-doc2',
};

const RUSSIAN = {
  workspace: 'Работа',
  ids: IDS,
  titles: {
    project: 'Проект Atlas',
    spec: 'Atlas — тех. задание',
    repo: 'atlas/core — GitHub',
    plan: 'План спринта',
    research: 'Исследования',
    mdn: 'MDN — tabs API',
    figma: 'Figma — структура дерева',
    later: 'Почитать позже',
    article: 'IndexedDB в расширениях',
    ideas: 'Идеи',
  },
  planNote: [
    '# План спринта',
    '',
    'Собрать MVP структуры вкладок и проверить на реальном браузере.',
    '',
    '## Задачи',
    '',
    '- [x] Модель данных в IndexedDB',
    '- [x] Дерево с drag and drop',
    '- [ ] Синхронизация с полосой вкладок',
    '- [ ] Проверка на Firefox',
    '',
    '> Заметка открывается в шторке снизу и в отдельной вкладке.',
    '',
  ].join('\n'),
  ideasNote: ['# Идеи', '', '- [ ] Экспорт папки в ZIP', ''].join('\n'),
};

const ENGLISH = {
  workspace: 'Work',
  ids: IDS,
  titles: {
    project: 'Project Atlas',
    spec: 'Atlas — technical brief',
    repo: 'atlas/core — GitHub',
    plan: 'Sprint plan',
    research: 'Research',
    mdn: 'MDN — tabs API',
    figma: 'Figma — tree layout',
    later: 'Read later',
    article: 'IndexedDB in extensions',
    ideas: 'Ideas',
  },
  planNote: [
    '# Sprint plan',
    '',
    'Ship the tab tree and try it in a real browser.',
    '',
    '## Tasks',
    '',
    '- [x] Data model on IndexedDB',
    '- [x] Drag-and-drop tree',
    '- [ ] Keep the tab strip in order',
    '- [ ] Try it in Firefox',
    '',
    '> A note opens beside the page and in a tab of its own.',
    '',
  ].join('\n'),
  ideasNote: ['# Ideas', '', '- [ ] Export a folder to ZIP', ''].join('\n'),
};
