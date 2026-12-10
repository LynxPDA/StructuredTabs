# Итерация 9. Аудит надёжности и кроссбраузерные исправления (Firefox 140+ и Chromium 138+)

Подробный план устранения проблем, найденных при аудите кодовой базы. Приоритет — надёжная работа данных, жизненного цикла вкладок, прав манифеста и интерфейса в обоих поддерживаемых браузерах (Firefox в приоритете, затем Chromium) без нарушения обратной совместимости бэкапов и существующих профилей.

## Принятые архитектурные решения

- **Контейнеры Firefox (`contextualIdentities` и `cookies`).** Функциональность контейнеров уже реализована и покрыта тестами, но не работает в живом Firefox из-за отсутствия прав в манифесте. Решение: добавить `contextualIdentities` и `cookies` в `permissions` только для Firefox-сборки в `wxt.config.ts` (в Chromium-манифест они не попадают). В Firefox без host-permissions право `cookies` открывает доступ к `cookieStoreId` и API контейнеров, не требуя отдельной ручной активации. Проверить сборку через `web-ext lint` (0 ошибок, 6 вендорных предупреждений) и через `npm run e2e:firefox`.

- **Кнопка панели инструментов в Firefox (`action` + `sidebar_action`).** В `src/lib/tab-sync.ts` уже написан обработчик клика по кнопке расширения для переключения сайдбара, но в Firefox-манифесте отсутствует `action`. Решение: объявить `action: { default_title: 'StructuredTabs' }` и для Firefox-сборки, чтобы клик по иконке расширения в панели инструментов переключал сайдбар одинаково в обоих браузерах. Вызов `sidebarAction()?.toggle?.()` выполнять синхронно в обработчике события, не расходуя user gesture на `await`.

- **Защита IndexedDB в Firefox (`navigator.storage.persist()`).** При наличии `unlimitedStorage` в манифесте Firefox переводит базу из `best-effort` в `persistent` мгновенно и без показа диалога, но только после явного вызова `navigator.storage.persist()`. Решение: вызывать `navigator.storage.persist()` один раз при инициализации хранилища (безопасно с проверкой наличия API, чтобы не мешать тестам в Node и Chromium).

- **Поповеры (`CalendarPopover` и `row-palette`).** По правилам проекта (`AGENTS.md` §12) любой поповер рендерится через `createPortal` в `document.body` и позиционируется от `getBoundingClientRect()` якоря с переворотом у правого и нижнего краёв. Сейчас так сделан только `TableTools.tsx`, а календарь и палитра цвета строки рендерятся в потоке DOM и рискуют обрезаться границами `.app__tree` или перекрываться панелью «Нераспределённых». Решение: перевести оба поповера на `createPortal` в `document.body` с пересчётом координат при `scroll` и `resize`.

---

## Этап 1. Целостность данных, хранилище и права манифеста

- [x] **Включить права Firefox Containers и кнопку тулбара в `wxt.config.ts`.** Добавить для Firefox-сборки `'contextualIdentities'` и `'cookies'` в `permissions`, а также секцию `action: { default_title: 'StructuredTabs' }`. Проверить, что Chromium-манифест остался без лишних прав, `tests/manifest.test.ts` зелёный, а `npx web-ext lint --source-dir .output/firefox-mv3` даёт 0 ошибок и ровно 6 вендорных предупреждений.

- [x] **Запрашивать `persistent`-режим IndexedDB при старте.** Добавить в `src/lib/db.ts` идемпотентную функцию запроса `navigator.storage?.persist?.()` (с проверкой `persisted()` и подавлением ошибок в средах без `StorageManager`) и вызывать её из `ensureInitialData()`.

- [x] **Исправить `ConstraintError` при подъёме дочерних строк в `src/lib/actions.ts`.** В `dropUnpinnedNode` и `deleteNode(id, false)` при подъёме детей на уровень `node.parentId` назначать им новые уникальные ключи `order` через `newOrder` (с учётом границы перед Jira-блоком в родительской папке, чтобы поднятые ручные строки не попадали ниже JQL-блока) и выполнять подъём и удаление в одной транзакции `db.transaction('rw', ...)`. Покрыть тестом в `tests/data-safety.test.ts` (случай, когда у родителя и у удаляемой строки совпадают начальные `order` `a0`).

- [x] **Устранить утечку `BroadcastChannel` в `src/lib/sync-channel.ts`.** Заменить создание `new BroadcastChannel(CHANNEL)` на каждый вызов `broadcastChange()` на лениво инициализируемый общий канал модуля (с защитой на случай закрытия/недоступности API).

- [x] **Защитить импорт бэкапов и папок от циклов и бинарных файлов.**
  1. В `src/lib/backup.ts` (`assertParentLinks`) добавить проверку на циклические ссылки `parentId` (самоссылка и многошаговый цикл `A -> B -> A`), а в `src/components/TreePanel.tsx` (`subtreeTotals`) добавить `visited`-множество, чтобы даже повреждённая база не уходила в бесконечную рекурсию.
  2. В `src/lib/import-folder.ts` (`readDirectoryFiles`) фильтровать выбранные файлы по поддерживаемым именам (`.md`, `.url`, `.gitkeep`) до вызова `await file.text()`, чтобы импорт хранилища Obsidian с изображениями и PDF не читал в память бинарные файлы. Покрыть тестами в `tests/backup.test.ts` и `tests/import-folder.test.ts`.

---

## Этап 2. Синхронизация вкладок и надёжность Chrome MV3 / Firefox

- [x] **Исключить потерю событий при пробуждении фонового воркера в `src/lib/tab-sync.ts`.** Во всех слушателях (`onUpdated`, `onRemoved`, `onActivated`, `onMoved`) дожидаться завершения инициализации через `await syncPromise` вместо раннего `if (!ready) return;` (для `onRemoved` — внутри `enqueueRemove`, чтобы сохранялась строгая очерёдность). Проверить, что повторные пробуждения Service Worker в Chrome MV3 больше не теряют закрытия и обновления вкладок.

- [x] **Сохранять `pendingCreate` в `browser.storage.session` для переживания засыпания Service Worker.** Дублировать записи ожидающих URL вкладок (`tabId -> openerTabId`) в `browser.storage.session` (если пространство доступно) и очищать их при привязке или закрытии вкладки, сохраняя быстрый кэш в памяти.

- [x] **Починить автопривязку закладок (`adoptReopenedBookmark`) и защиту `doc`-узлов в `tabs.onUpdated`.**
  1. Если в `onUpdated` приходит реальный URL для непривязанной вкладки без `pendingCreate` и без `nodeIdForTab` (например, открытой из новой пустой вкладки или закладки браузера), вызывать `adoptReopenedBookmark(tab)`.
  2. Обновлять `patch.url` и `patch.favIconUrl` в `onUpdated` только при `node.type === 'tab'`, чтобы переходы внутри открытой страницы редактора заметки не переписывали URL `doc`-узла.
  3. В `closeStaleNoteTabs` вызывать `broadcastChange()` только если реально закрыта хотя бы одна вкладка-заметка, избегая лишних обновлений при каждом переключении вкладки.

- [x] **Починить горячую клавишу `toggle-panel` (`Alt+Shift+S`) в Chrome и Firefox.** В `browser.commands?.onCommand.addListener((command, tab) => ...)` в Firefox вызывать `sidebarAction()?.toggle?.()` синхронно; в Chrome брать `tab?.windowId` прямо из аргумента `onCommand` и синхронно вызывать `sidePanel()?.open({ windowId: tab.windowId })`, используя `browser.windows.getLastFocused()` только как запасной путь при отсутствии `tab?.windowId`.

- [x] **Исправить `openDocPage` (`src/components/App.tsx`) и `openNewTabInTree` (`src/lib/actions.ts`).**
  1. В `openDocPage` не передавать явный ключ `windowId: undefined` в `browser.tabs.create` (схема Firefox отвечает `TypeError`), искать узел в `db.nodes` (по `nodeId` или индексу `docId`) вместо React-состояния `nodes`, и передавать `created.id` из `handleAddDoc` — чтобы свежесозданная заметка всегда сразу получала привязку.
  2. В `openNewTabInTree` передавать `windowId` активного окна (условно) и контейнер рабочего пространства через `withContainer` (с откатом на обычную вкладку при удалённом контейнере), а при сбое `tabs.create` удалять заранее созданную пустую строку `node.id`.

- [x] **Покрыть все сценарии этапа тестами.** Добавить unit-тесты в `tests/tab-sync.test.ts` и `tests/new-tab.test.ts` на: обработку событий до завершения `reconcileBindings`, `adoptReopenedBookmark` через `onUpdated`, сохранность полей `doc` при `onUpdated`, откат `openNewTabInTree` при ошибке `tabs.create`, работу с контейнером рабочего пространства.

---

## Этап 3. Перетаскивание, диалоги, карточка свойств и редактор заметок

- [x] **Починить перетаскивание выделенной группы во «Входящие» и бросок из «Входящих» на заметки.**
  1. В `src/components/InboxPanel.tsx` при `onDrop` передавать в `onSendToInbox` весь массив `data.nodeIds?.length ? data.nodeIds : [data.nodeId]`; в `src/components/App.tsx` возвращать все выбранные строки (пропуская строки с `jiraIssue` и вложенные в уже возвращаемого родителя).
  2. В `src/components/TreeRow.tsx` в `dropTargetForElements.canDrop` разрешить приём `data.kind === 'inbox'` и на строках `doc` (позиция `before`/`after` уже рассчитывается в `dropPositionFor` с `canContain === false`).

- [x] **Исправить поведение `Enter` в диалоге выбора (`Dialog.tsx`).** В `src/components/Dialog.tsx` не перехватывать клавишу `Enter` с вызовом `onResolve(true)`, когда `request.kind === 'choice'` — пусть срабатывает нативный клик по кнопке в фокусе.

- [x] **Устранить потерю `inlineNote` в `src/components/NodePropsDrawer.tsx`.** Хранить черновик и флаг несохранённых изменений в ref и сбрасывать (flush) текст при `onBlur`, при переключении `node.id` и при размонтировании компонента вместо молчаливого `clearTimeout`.

- [x] **Починить реактивность кнопки «Ссылка» и гонку чекбоксов в редакторе.**
  1. В `src/components/WysiwygEditor.tsx` заменить `editor.isActive('link')` в рендере на реактивное значение из `toolbarState` (`useEditorState`).
  2. В `src/components/EditorPage.tsx` в `onToggleTask` (режим `split`) отменять отложенный таймер `timer.current`, обновлять `draftRef.current = next` и сбрасывать `dirty.current = false` перед `updateDocContent(doc.id, next)`, чтобы дебаунс или `flush()` не откатывали переключённый чекбокс.

- [x] **Перевести `CalendarPopover` и `row-palette` на `createPortal` в `document.body`.** Вынести общую логику позиционирования поповера от `anchor.getBoundingClientRect()` (переворот у правого и нижнего краёв, обновление при `scroll` и `resize`, закрытие по клику снаружи и `Escape`) и применить её в `src/components/CalendarPopover.tsx` и палитре цвета в `src/components/TreeRow.tsx`. Проверить на скриншотах и в `scripts/e2e-calendar.mjs`, что поповеры не обрезаются у границ панели и при прокрутке.

---

## Этап 4. Гигиена кода и мелкие недочёты интерфейса

- [x] **Починить сброс иконки в `InboxRow` и фокус поиска в `Toolbar`.**
  1. В `src/components/InboxPanel.tsx` (`InboxRow`) сбрасывать состояние `failed` при изменении `tab.favIconUrl` (аналогично `Favicon` в `TreeRow.tsx`).
  2. В `src/components/Toolbar.tsx` фокусировать поле поиска только по явному действию пользователя (нажатие `/` или открытие панели фильтра), а не при каждом начальном монтировании панели с сохранённым `settings.showFilter === true`.

- [x] **Убрать мёртвый код, дубли и устаревшие ключи словаря.**
  1. Удалить неиспользуемые `saveOrderForNode` (`src/lib/actions.ts`), `useBoundTabCount` (`src/lib/useData.ts`), `addRootFolder` (`src/components/Toolbar.tsx`), `isFirefoxRuntime` (`src/lib/browser-api.ts`).
  2. Удалить неиспользуемые ключи переводов из обоих словарей `src/lib/i18n.ts` (`workspace.placement*`, `workspace.container`, `workspace.noContainer`, `workspace.exportBackup`, `workspace.importBackup`, `workspace.confirmDelete`, `tree.dropHere`, `tree.rootDrop`) и проверить `tests/i18n.test.ts`.
  3. В `src/components/App.tsx` убрать двойной вызов `parseBackup(parsed)` в `handleImportBackup`, обновить устаревший комментарий над `handleExportBackup` (ZIP, не JSON) и добавить `workspaceId` в массив зависимостей `pinActiveTab`.

---

## Этап 5. Проверка, скриншоты и документация

- [x] **Прогнать полный набор автоматических проверок.** Выполнить `npm run check` (`tsc`, все unit-тесты, обе сборки), `npm run deploy`, `npx web-ext lint --source-dir .output/firefox-mv3` (0 ошибок, 6 вендорных предупреждений), `npm run e2e` (все наборы в Chrome) и `npm run e2e:firefox` (включая проверку доступности контейнеров и `navigator.storage.persisted()` в реальном Firefox).

- [x] **Переснять и проверить глазами скриншоты на обоих языках.** Запустить `npm run screens` и при визуальных изменениях обновить витрину `npm run screens -- --lang=en --out=docs/img`, просмотрев PNG глазами (в том числе поповер календаря и палитру цвета внизу прокрученного дерева).

- [x] **Обновить документацию и закрыть задачи.** Актуализировать `docs/ARCHITECTURE.md` (права контейнеров и `action` в Firefox, `navigator.storage.persist()`, устойчивость MV3-слушателей и портальные поповеры) и при необходимости `README.md`; отметить выполненные пункты в `todo.md` отдельным коммитом.
