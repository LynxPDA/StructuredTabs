/**
 * Seeds a demo workspace through raw IndexedDB.
 *
 * Runs after the app booted, so the schema already exists: opening IDB without a
 * version number avoids fighting Dexie's own version counter. Kept in its own
 * module so the screenshot and e2e scripts can share it without executing the
 * screenshot pipeline as an import side effect.
 */
export async function seed(page) {
  return page.evaluate(async () => {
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
      name: 'Работа',
      icon: '💼',
      order: 'a0',
      activePeekDocId: null,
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

    const nodes = [
      node({ id: 'n-proj', type: 'folder', order: 'a0', title: 'Проект Atlas', status: 'in_progress', color: 'blue' }),
      node({ id: 'n-spec', type: 'tab', parentId: 'n-proj', order: 'a0', title: 'Atlas — тех. задание', url: 'https://example.com/atlas/spec', tabState: 'active' }),
      node({ id: 'n-repo', type: 'tab', parentId: 'n-proj', order: 'a1', title: 'atlas/core — GitHub', url: 'https://github.com/example/atlas', tabState: 'active', lockUrl: true }),
      node({ id: 'n-plan', type: 'doc', parentId: 'n-proj', order: 'a2', title: 'План спринта', docId: 'd-plan', tasksTotal: 4, tasksDone: 2 }),
      node({ id: 'n-research', type: 'folder', parentId: 'n-proj', order: 'a3', title: 'Исследования', collapsed: false }),
      node({ id: 'n-mdn', type: 'tab', parentId: 'n-research', order: 'a0', title: 'MDN — tabs API', url: 'https://developer.mozilla.org/docs/Mozilla/Add-ons/WebExtensions/API/tabs', tabState: 'saved' }),
      node({ id: 'n-figma', type: 'tab', parentId: 'n-research', order: 'a1', title: 'Figma — структура дерева', url: 'https://figma.com/file/demo', tabState: 'saved' }),
      node({ id: 'n-later', type: 'folder', order: 'a1', title: 'Почитать позже', status: 'todo' }),
      node({ id: 'n-article', type: 'tab', parentId: 'n-later', order: 'a0', title: 'IndexedDB в расширениях', url: 'https://example.com/idb', tabState: 'discarded' }),
      node({ id: 'n-doc2', type: 'doc', order: 'a2', title: 'Идеи', docId: 'd-ideas', tasksTotal: 1, tasksDone: 0, color: 'amber' }),
    ];

    const content = [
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
    ].join('\n');

    const ideas = ['# Идеи', '', '- [ ] Экспорт папки в ZIP', ''].join('\n');

    const docs = [
      { id: 'd-plan', workspaceId: 'ws-demo', title: 'План спринта', content, updatedAt: now },
      { id: 'd-ideas', workspaceId: 'ws-demo', title: 'Идеи', content: ideas, updatedAt: now },
    ];

    await put(db, 'workspaces', [ws]);
    await put(db, 'nodes', nodes);
    await put(db, 'docs', docs);
    db.close();
    return nodes.length;
  });
}
