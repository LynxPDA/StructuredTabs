# todo.md — План доработок (Итерация 4)

Документ содержит выверенный пошаговый план четвёртой итерации: защита пользовательских данных, надёжность Inbox и окон, умное связывание вкладок (включая Chromium), отказ от синхронизации полосы браузера, чистка строки и оверлей действий, палитра в двух местах, разделение меню пространства и настроек, двухслойный ZIP-импорт/экспорт, доработка UI/клавиатуры и автоматизация E2E в реальном Firefox.

---

## Этап 1. Защита заметок и пользовательских данных от случайного удаления

- [x] **Фикс критического бага удаления `.md`-заметок (`src/lib/tab-sync.ts`, `src/lib/actions.ts`):** когда страница заметки (`editor.html?docId=...`) открыта справа, `openDocPage` создаёт для неё запись в `db.bindings`. Сейчас при закрытии этой вкладки крестиком (или при закрытии окна с открытой заметкой) срабатывает `tabs.onRemoved` → у узла `node.type === 'doc'` нет `lockUrl` → вызывается `dropUnpinnedNode(node)` → физически стираются `TreeNode` и `DocRecord` из базы! Исправить в `tabs.onRemoved` и `closeNodeTab`: если `node.type !== 'tab'`, удалять **только** запись из `db.bindings` и вызывать `broadcastChange()`, никогда не вызывая `dropUnpinnedNode` и `markTabSaved`.
- [x] **Умная защита узлов с пользовательскими метаданными (`hasUserMetadata` в `src/lib/actions.ts`):** завести чистый предикат `hasUserMetadata(node: TreeNode): boolean`, возвращающий `true`, если пользователь уже вложил в узел ручную работу: задан `customTitle`, непустой `inlineNote`, установлен `status`, `startDate`, `dueDate`, непустой `labels` или собственный `color`.
- [x] **Автоматическое сохранение вкладок с метаданными:**
  1. В `updateNode` / `setNodeColor` / `setNodeStatus` (или едином хелпере в `src/lib/actions.ts`): при установке пользователем любого из полей `hasUserMetadata` на узле `type === 'tab'` автоматически ставить `lockUrl: true` (с захватом живого адреса, если `node.url` пуст), чтобы заполненная карточка задачи вела себя как постоянная закладка.
  2. В `tabs.onRemoved` и `closeNodeTab`: проверять `if (node.lockUrl || hasUserMetadata(node))` → переводить в `tabState: 'saved'`, а в `dropUnpinnedNode` пускать только действительно временные пустые вкладки без закрепления и без свойств.
- [x] **Кольцевой буфер авто-снимков БД (`src/lib/snapshots.ts` + `db.meta`):** вместо хрупкой одиночной записи только под закрытие окна хранить в `db.meta` под ключом `'autoSnapshots'` массив до **5 последних снимков** `{ id, reason: 'window_close' | 'before_restore' | 'manual', createdAt, nodeCount, backup: BackupFile }`:
  1. **Закрытие окна без гонки:** в браузерах события `tabs.onRemoved(tabId, { windowId, isWindowClosing })` приходят **раньше**, чем финальный `windows.onRemoved`! Поэтому в `src/lib/tab-sync.ts` сериализовать обработку `tabs.onRemoved` через промис-очередь и при **первом** событии с `removeInfo.isWindowClosing === true` для данного `windowId` (с дедупликацией по `Set<number>` закрывающихся окон, очищаемому по `windows.onRemoved` / таймеру 5 с) синхронно в начале очереди снимать `saveAutoSnapshot('window_close')` **до** первого `dropUnpinnedNode`. Незакреплённые пустые вкладки после этого штатно удаляются по правилу закрытия вкладки, но снимок до их удаления уже сохранён.
  2. **Перед разрушающим восстановлением бэкапа:** в `restoreBackup()` (`src/lib/backup.ts`) перед `clear()` автоматически сохранять `saveAutoSnapshot('before_restore')`.
  3. **Восстановление из авто-снимка (`restoreFromSnapshot`):** в поповере настроек показать секцию недавних авто-снимков (время + причина + число узлов). Восстановление вливает отсутствующие пространства/узлы/документы с перегенерацией `id` при коллизиях (или заменяет базу через подтверждение `useDialog()`), переводя все вкладки в `tabState: 'saved'`.
- [x] **Юнит-тесты в `tests/tab-sync.test.ts` и `tests/snapshots.test.ts`:**
  1. Закрытие вкладки открытого редактора `.md` удаляет `binding`, но оставляет `TreeNode` и `DocRecord` целыми.
  2. Незакреплённая вкладка с `inlineNote` / `dueDate` / `status` / `labels` при закрытии вкладки остаётся `saved`, а пустая незакреплённая — удаляется с подъёмом детей.
  3. Пачка `tabs.onRemoved` с `isWindowClosing: true` создаёт ровно один снимок **до** удаления незакреплённых вкладок, и из этого снимка структура восстанавливается целиком.

---

## Этап 2. Надёжное обновление Inbox и привязка панели к своему окну

- [x] **Зафиксировать собственное окно панели в `src/lib/useLiveTabs.ts`:** сейчас `refresh()` при каждом вызове делает `tabs.query({ active: true, currentWindow: true })` и гадает, какое окно текущее. В момент `tabs.onRemoved` закрытая активная вкладка уже удалена, а следующая ещё не активировалась, из-за чего запрос может вернуть `[]` или чужое сфокусированное окно! Исправить:
  1. При монтировании эффекта один раз определить `ownWindowId` через `browser.windows.getCurrent()` и хранить его в `let panelWindowId: number | undefined`.
  2. Запрашивать вкладки строго через `browser.tabs.query(panelWindowId != null ? { windowId: panelWindowId } : { currentWindow: true })`. Активную вкладку находить прямо в полученном массиве (`raw.find((t) => t.active)?.id ?? null`) — это убирает лишний IPC-вызов `tabs.query` вдвое и исключает промах мимо окна.
- [x] **Мгновенный отклик на `tabs.onRemoved` и оптимистичное удаление строки:**
  1. В обработчике `browser.tabs.onRemoved` в `useLiveTabs.ts` сразу синхронно убирать закрытый `tabId` из локального стейта `setTabs((prev) => prev.filter((t) => t.id !== removedTabId))` **и** следом вызывать немедленный `void refresh()` без 60-мс дебаунса! Тогда даже если фоновый таймер документа заторможен, закрытая вкладка исчезает из Inbox в тот же тик.
  2. Для потоковых событий (`onCreated`, `onUpdated`, `onMoved`, `onActivated`, `onAttached`, `onDetached`) оставить коалесцирующий `schedule()` (60 мс).
- [x] **Пробуждение панели после скрытия/разморозки (без паразитного поллинга):** подписаться на `document.addEventListener('visibilitychange')` (при `document.visibilityState === 'visible'` — немедленный `void refresh()`), `window.addEventListener('pageshow')`, `browser.windows.onFocusChanged` и `browser.tabs.onReplaced`. Слепой `setInterval` каждые 2 секунды **не добавлять** — с оптимистичным фильтром `onRemoved` + `ownWindowId` + `visibilitychange` он не нужен и не будет греть реактивный цикл впустую.
- [x] **Оживить настройку `autoBindOnRestore` при открытии существующей закладки (`src/lib/tab-sync.ts`):** поле `Settings.autoBindOnRestore` уже есть в `src/lib/types.ts` (default `true`), но нигде не читается! Когда открывается новая вкладка без `openerTabId` (например, клик по ссылке из мессенджера или почты) и `settings.autoBindOnRestore !== false`, если в активном пространстве есть ровно один спящий закреплённый узел (`type === 'tab' && lockUrl && tabState === 'saved'`) с тем же `normalizeUrl(url)` без живого `binding` — автоматически привязывать вкладку к этому узлу (`bindTab`), вместо того чтобы плодить дубль в Inbox при мёртвой серой строке в дереве.

---

## Этап 3. Точное восстановление привязок в Chromium и удаление синхронизации полосы вкладок

- [x] **Удалить синхронизацию порядка вкладок браузера (решение пользователя: панель и полоса независимы):**
  1. Удалить `syncBrowserTabOrder` и `moveNodeAndSyncOrder` из `src/lib/actions.ts`; в `src/components/App.tsx` (`handleMoveNode`) вызывать напрямую `void moveNode(...)`.
  2. Удалить `syncTabOrder` из `Settings` и `DEFAULT_SETTINGS` в `src/lib/types.ts`, убрать переключатель из меню и ключ `workspace.syncTabOrder` из обоих словарей `src/lib/i18n.ts`. В `parseBackup` / чтении старых `settings` лишний ключ игнорируется автоматически, существующие профили не ломаются.
  3. Удалить блок `describe('browser tab strip order')` из `tests/tab-sync.test.ts` и упоминание `syncTabOrder: true` из `scripts/e2e-tabs.mjs`. Оставить `tabs.onMoved` только для `broadcastChange()`.
- [x] **Расширить сигнатуру `TabBinding` для точного `reconcileBindings()` в Chromium (`src/lib/types.ts`, `src/lib/actions.ts`, `src/lib/tab-sync.ts`):**
  1. Добавить в `TabBinding` необязательные поля `lastKnownIndex?: number` и `pinned?: boolean` (схему Dexie менять не нужно: неиндексируемые поля хранятся в объекте `bindings` прозрачно). Заполнять их в `bindTab()`, `tabs.onUpdated` и `tabs.onMoved`.
  2. Исправить `reconcileBindings()` в `src/lib/tab-sync.ts`:
     - Сначала снять карту старых привязок `previousByNodeId = new Map(bindings.map((b) => [b.nodeId, b]))`, и только потом чистить мёртвые `tabId`.
     - В Firefox сначала пробовать точное восстановление через `sessions.getTabValue(tabId, 'structuredNodeId')` по всем свободным вкладкам до URL-матчинга!
     - Для оставшихся узлов (основной путь Chromium после рестарта браузера) матчить вкладку как по `normalizeUrl(node.url)`, так и по **`normalizeUrl(prevBinding?.lastKnownUrl)`** — это чинит отвал закреплённой вкладки (`lockUrl`), которая перед рестартом ушла по внутренней ссылке на другой URL!
     - Если на один URL претендуют несколько открытых вкладок-дубликатов, выбирать лучшего кандидата по скорингу: совпадение `lastKnownTitle` (+100), совпадение `pinned` (+20), минимальная разница `|tab.index - prevBinding.lastKnownIndex|` внутри окна. Сортировать узлы-кандидаты с одинаковым URL по возрастанию `prevBinding.lastKnownIndex`, чтобы две одинаковые вкладки на позициях 2 и 9 после рестарта гарантированно встали к своим узлам, а не перепутались.
- [x] **Юнит-тесты в `tests/tab-sync.test.ts`:**
  1. Две вкладки с одинаковым URL (`https://example.com/doc`), но разными `title` или разными `index` (1 и 5) после рестарта (`reconcileBindings` с новыми `tabId`) привязываются каждая к своему узлу, сохраняя свои `inlineNote` и позиции в дереве.
  2. Закреплённый узел (`node.url = 'https://app.example/home'`), живая вкладка которого перед рестартом ушла на `'https://app.example/settings'` (`lastKnownUrl`), после рестарта успешно перепривязывается к восстановленной вкладке `'https://app.example/settings'` и сохраняет индикатор `lockDrifted`.

---

## Этап 4. Чистка строки дерева, визуальные состояния и UX узкой панели

- [x] **Погасить пустой слот шеврона (`src/styles/main.css`):** `.row-caret:hover` (специфичность 0,2,0) сейчас перебивает `.row-caret--empty { background: none }` (0,1,0) и рисует серый квадратик 14×14, похожий на сломанный чекбокс. Задать `.row-caret--empty { visibility: hidden; pointer-events: none; }` — отступ 14 px под выравнивание иконок сохраняется, любой hover/focus исчезает.
- [x] **Убрать дублирующие кнопки строки (`src/components/TreeRow.tsx`, `src/components/TreePanel.tsx`, `src/components/App.tsx`, `src/lib/i18n.ts`):**
  1. Полностью удалить кнопку «Вернуть в Нераспределённые» (`tree.sendToInbox`) из `.row-actions` у папок и заметок (перетаскивание в Inbox и batch-панель делают то же самое). Проп `onSendToInbox` удалить из `TreeRow` и `TreePanel`, оставив только на `InboxPanel` в `App.tsx`.
  2. Полностью удалить кнопку `+` (`tree.addChild`) со строк папок: создание элемента в нужной папке делается через тулбар (`creationSpot`) и DnD. Удалить `onCreateChild` и `handleCreateChild`.
  3. Добавить для строки папки компактное парное действие **«Открыть все вкладки в ветке»** (`openSubtreeTabs` в `src/lib/actions.ts`, иконка `external` / `folder-open`, показывается только если в поддереве есть закрытые `saved`-вкладки; при > 8 вкладках спрашивать подтверждение через `useDialog()`, симметрично `handleCloseSubtree`).
  4. Удалить мёртвые ключи `tree.addChild` и `tree.sendToInbox` из обоих словарей `src/lib/i18n.ts`; обновить `scripts/e2e-inbox.mjs`.
- [x] **Убрать прыжки заголовка при наведении (оверлей `.row-actions` в `src/styles/main.css` и `src/components/TreeRow.tsx`):**
  1. Разделить правую часть `.tree-row` на два слоя: постоянные компактные индикаторы строки (`.row-badges`: `TaskBadge`, счётчик папки, пилюля дедлайна, первый лейбл, точка статуса `.status-pill`) и всплывающий поверх правого края блок кнопок `.row-actions` (`position: absolute; right: 4px; top: 50%; transform: translateY(-50%); background: linear-gradient(90deg, transparent, var(--bg-hover) 14px, var(--bg-hover)); padding-left: 16px;`), видимый при `:hover`, `.is-selected` или `:focus-within` (кнопка `sliders` остаётся в `.row-actions`, а при раскрытой карточке `expanded` подсвечена).
  2. Благодаря этому `.row-title` **никогда не сжимается и не дёргается**, когда пользователь ведёт мышь сверху вниз по списку вкладок.
- [x] **Развести визуально состояния `active`, `discarded` и `saved` (`src/components/TreeRow.tsx`, `src/styles/main.css`):**
  1. Сейчас `closed = node.tabState !== 'active'` красит одинаково серым и закрытую закладку (`saved`), и живую, но выгруженную браузером из памяти вкладку (`discarded`).
  2. Разделить классы: `.is-saved` (`node.tabState === 'saved'` — вкладки нет в полосе: приглушённый текст `var(--fg-dim)`, обесцвеченная иконка, кнопка «Закрыть вкладку» скрыта) и `.is-discarded` (`node.tabState === 'discarded'` — вкладка открыта в полосе, но спит в RAM: обычный читаемый заголовок, слегка приглушённая иконка `opacity: 0.7`, кнопка «Закрыть вкладку» доступна!).
  3. Усилить подсветку текущей активной вкладки окна (`.tree-row.is-active-tab`): мягкий фон `var(--accent-soft)` + `font-weight: 600`, чтобы взгляд мгновенно находил открытую справа страницу.
  4. Исправить сырой `title={node.status}` у `.status-pill` (`TreeRow.tsx:546`) на локализованный `title={t(\`status.${node.status}\`)}`.
- [x] **Кнопка быстрого сохранения текущей вкладки и живой Empty State (`src/components/Toolbar.tsx`, `src/components/TreePanel.tsx`, `src/components/App.tsx`):**
  1. В тулбар рядом с `+ Папка` и `+ Заметка` добавить кнопку **«Закрепить текущую вкладку сюда»** (`toolbar.pinActiveTab`, иконка `pin` / `plus-tab`): активна, когда текущая вкладка окна есть и ещё не привязана к структуре (`activeTabId != null && !boundTabIds.has(activeTabId)` и не внутренний URL). По клику вставляет вкладку в `creationSpot()` через `adoptInboxTab` — один клик вместо скролла в Inbox и долгого DnD через всё дерево!
  2. В пустом состоянии дерева (`.tree-empty`, когда `nodes.length === 0 && !query && filters.size === 0`) показать под короткой подсказкой 3 компактные кнопки быстрого старта: «+ Закрепить текущую вкладку» (если есть непривязанная), «+ Новая папка», «Импорт папки / ZIP».
- [x] **Клавиатурная навигация по дереву (`src/components/TreePanel.tsx`, `src/components/TreeRow.tsx`):**
  Добавить стандартную навигацию ARIA TreeView на строках `[role="treeitem"]`:
  - `ArrowDown` / `ArrowUp` — фокус и выделение следующей/предыдущей видимой строки дерева;
  - `ArrowRight` — развернуть свёрнутую папку, либо перейти к первому дочернему узлу;
  - `ArrowLeft` — свернуть развёрнутую папку, либо перейти к родительской строке;
  - `Space` — открыть/закрыть карточку свойств (`onToggleExpand`) текущей строки;
  - `Enter`, `F2`, `Delete` — работают как сейчас.

---

## Этап 5. Палитра в карточке свойств и 100% чистота локализации карточки

- [x] **Вернуть выбор цвета акцента в `src/components/NodePropsDrawer.tsx`:**
  1. Добавить под строкой лейблов строку `<span className="props-label">{t('props.accent')}</span>` с 8 круглыми свотчами из `ACCENT_KEYS` (`ACCENT_COLORS[key]`, `aria-label={accentLabel(key)}`) и кнопкой сброса «нет своего цвета» (`tree.paletteClear`).
  2. Отражать **только собственный** цвет узла (`node.color === key ? 'is-on' : ''`), без подсказки об унаследованном цвете родителя: если собственного цвета нет, ни один цветной кружок не выбран, а кнопка «нет цвета» отмечена как активное состояние.
  3. Передавать изменение через `onPatch({ color: key })` / `onPatch({ color: undefined })` (или `onPickColor` → `setNodeColor`).
- [x] **Оставить палитру на акцентной полоске `.row-accent` (`src/components/TreeRow.tsx`):** клик по левой полоске по-прежнему открывает компактный поповер `.row-palette` с теми же 8 цветами и кнопкой сброса — обе точки входа работают синхронно.
- [x] **Починить локализацию placeholder даты (`src/components/NodePropsDrawer.tsx`, `src/lib/i18n.ts`):** заменить захардкоженный русский литерал `placeholder="ДД.ММ.ГГГГ"` на `placeholder={t('props.datePlaceholder')}` (`'DD.MM.YYYY'` в EN, `'ДД.ММ.ГГГГ'` в RU) и добавить ключ `props.accent` в оба словаря.

---

## Этап 6. Разделение меню пространства и поповера настроек

- [x] **Добавить иконку шестерёнки `settings` (и при необходимости `pin` / `folder-open`) в строгий union `IconName` в `src/components/Icon.tsx`.**
- [x] **Вынести меню рабочего пространства в `src/components/WorkspaceMenu.tsx`:**
  Открывается кликом по названию текущего пространства слева в тулбаре. Состав пунктов сверху вниз:
  1. Список пространств (с галочкой на активном);
  2. `+ Новое пространство`, `Переименовать`, `Закрыть все вкладки пространства`;
  3. Разделитель «Данные структуры»: `Экспорт пространства в ZIP`, `Импорт из ZIP / папки .md` (создаёт новое пространство, не затирая существующие!), `Подключение Jira`;
  4. Разделитель и опасный пункт `Удалить пространство`.
- [x] **Вынести поповер настроек в `src/components/SettingsMenu.tsx`:**
  Открывается кликом по кнопке-шестерёнке в правом верхнем углу тулбара (рядом с кнопкой `Inbox`). Закрывается по `mousedown` вне поповера и `Escape`, позиционируется `right: 0; top: 28px` внутри относительно позиционированной обёртки тулбара (без `position: fixed` согласно `AGENTS.md` §11). Состав пунктов:
  1. Секция «Новые вкладки, открытые из вкладки» (`child` / `sibling` / `inbox`);
  2. Секция «Контейнер пространства» (рендерится только в Firefox при `containers.length > 0`);
  3. Переключатели: `Подтверждать удаление` (`confirmDelete`), `Привязывать открытые закладки автоматически` (`autoBindOnRestore`);
  4. Секция «Язык» (`Auto` / `English` / `Русский`);
  5. Секция «Резервная копия базы»: `Экспорт полной копии (.zip)`, `Восстановить из копии (.zip / .json)`, плюс список авто-снимков `autoSnapshots` (Этап 1), если снимки есть.
- [x] **Разгрузить `src/components/Toolbar.tsx`:** оставить в нём саму шапку, кнопки быстрых действий (`Закрепить вкладку`, `Новая папка`, `Новая заметка`, `Свернуть всё`, `Поиск`, `Inbox`, `Настройки`) и раскрываемую строку поиска с чипами фильтров. Развести ключи словаря в `src/lib/i18n.ts` на `workspace.*` и `settings.*`.

---

## Этап 7. Двухслойный ZIP (пространство + полный бэкап) и честный round-trip импорта

- [x] **Чётко развести два сценария, чтобы импорт одного пространства никогда не стирал остальные:**
  1. **Экспорт/импорт пространства (в `WorkspaceMenu`) — неразрушающий, создаёт новое пространство:**
     - Добавить `buildWorkspaceZip(workspaceId)` в `src/lib/export-zip.ts`: обходит все корневые узлы пространства общим хелпером обхода (переиспользуемым и в `buildFolderZip(nodeId)`), раскладывает папки, `.md` с `frontMatter`, `.url` и `.gitkeep`, а также кладёт в корень архива метафайл `structuredtabs-workspace.json` (`{ format: 'structuredtabs-workspace', version: 1, exportedAt, workspace, nodes, docs }`).
     - Добавить `importWorkspaceFromZip(bytes: Uint8Array)` в `src/lib/import-folder.ts` (через `unzipSync` из `fflate`): если внутри архива есть `structuredtabs-workspace.json` — валидировать его и создавать **новое** пространство с перегенерацией `uid()` для всех `nodes` и `docs` (сохраняя 100% полей: цвета, `lockUrl`, `inlineNote`, `status`, даты, лейблы, иерархию вложенных вкладок!). Если метафайла нет (обычный ZIP из Obsidian или поштучный экспорт папки `buildFolderZip`) — передавать распакованные файлы в улучшенный `planImport()`.
  2. **Полный бэкап всех пространств (в `SettingsMenu`) — полная копия БД в ZIP с обратной совместимостью с JSON:**
     - Добавить `createBackupZip(): Promise<Uint8Array>` и `parseBackupArchive(file: arrayBuffer | text)` в `src/lib/backup.ts`: при экспорте создаёт ZIP, внутри которого лежит `structuredtabs-backup.json` (результат `createBackup()`) **плюс** человекочитаемые папки каждого рабочего пространства (`<WorkspaceName>/...`) для прозрачного чтения руками/Obsidian!
     - При восстановлении полной копии принимать **и `.zip`, и `.json`**: если выбран `.zip` с `structuredtabs-backup.json` — разбирать через `parseBackup()`, если выбран старый `.json` — разбирать напрямую через `parseBackup()` (100% обратная совместимость по правилу `AGENTS.md` §5). Перед перезаписью БД делать авто-снимок `before_restore` (Этап 1).
- [x] **Починить round-trip `planImport()` для обычных папок и сторонних ZIP (`src/lib/import-folder.ts`):**
  1. **Разбор YAML `frontMatter` в `.md`:** написать строгий беззависимостный парсер шапки `---\n...\n---\n\n`, читающий `start` → `startDate` (с проверкой `YYYY-MM-DD`), `due` → `dueDate`, `status` → `NodeStatus` (если входит в `STATUS_ORDER`), `labels: [...]` → `string[]`, и **отрезающий** шапку `frontMatter` от тела заметки `doc.content` (чтобы при повторном экспорте шапка не дублировалась и не висела мусором в тексте!). Счётчик чекбоксов `countTasks` считать уже по очищенному телу.
  2. **Импорт `.url`-ярлыков:** разбирать файлы `*.url` (секция `[InternetShortcut]`, строка `URL=...`), пропуская внутренние URL, и создавать узлы `type: 'tab'`, `lockUrl: true`, `tabState: 'saved'`.
  3. **Сохранение пустых папок (`.gitkeep`):** если путь заканчивается на `/.gitkeep`, создавать цепочку родительских папок `folder` в `planImport`, не создавая листовой файл; обновить проверку пустого импорта в `App.tsx` с `plan.notes === 0` на `plan.nodes.length === 0`, чтобы дерево из папок и `.url`-ссылок без `.md` импортировалось легально!
- [x] **Юнит-тесты в `tests/export-zip.test.ts`, `tests/import-folder.test.ts` и `tests/backup.test.ts`:**
  1. Round-trip папки без манифеста (`buildFolderZip` → распаковка → `planImport` → `applyImport`): сохраняются пустые папки (`.gitkeep`), ссылки (`.url` → `lockUrl: true`), даты/статусы/лейблы из `frontMatter`, а в `doc.content` нет сырого `---`.
  2. Round-trip пространства (`buildWorkspaceZip` → `importWorkspaceFromZip`): создаётся второе пространство рядом с первым, сохраняются `color`, `inlineNote`, вложенность вкладка-под-вкладкой, старое пространство не затронуто.
  3. Полный бэкап: старый JSON v1 читается, новый ZIP полного бэкапа читается, файл с `version: 999` отвергается с ошибкой до очистки БД.

---

## Этап 8. Автоматизация E2E в реальном Firefox и финальная приёмка

- [x] **Создать headless Firefox E2E-набор `scripts/e2e-firefox.mjs` и скрипт `npm run e2e:firefox` (0 новых npm-зависимостей):**
  Использовать установленный в системе Firefox (`/snap/firefox/current/usr/lib/firefox/firefox` с fallback на `which firefox`) и `/snap/bin/geckodriver --allow-system-access` по чистому WebDriver HTTP:
  1. Копировать собранный `.output/firefox-mv3` во временную директорию внутри `~/snap/firefox/common/` (требование файловой песочницы snap для Firefox на Ubuntu) с гарантированной очисткой в `finally`.
  2. Устанавливать аддон через `POST /session/:id/moz/addon/install` (`temporary: true`), проверять через `moz/context: 'chrome'`, что **нативный сайдбар Firefox реально открылся** (`window.SidebarController.isOpen === true`, `WebExtensionPolicy.getByID('structuredtabs@local')` активен, `docShellIsActive === true`).
  3. Прогонять в реальном движке Gecko + MV3 event page ключевые сценарии, где Firefox отличается от Chrome:
     - **Живой Inbox при закрытии вкладки:** открыть две локальные HTTP-вкладки, закрыть одну при активной другой — счётчик и строки Inbox обновляются мгновенно без переоткрытия панели;
     - **Защита открытой `.md`-заметки:** создать заметку, открыть `editor.html`, закрыть вкладку редактора — заметка и её текст остаются в дереве;
     - **Сессионная привязка `sessions.setTabValue` и `reconcileBindings`:** проверить, что привязка записывается в `sessions` и переживает пересборку;
     - **Два окна Firefox:** открыть второе окно `OpenBrowserWindow()`, убедиться, что панель первого окна видит только вкладки первого окна (`ownWindowId`), а закрытие второго окна сохраняет авто-снимок `window_close`.
- [x] **Обновить существующие Chrome E2E (`scripts/e2e-*.mjs`) и `scripts/screenshots.mjs`:**
  - Поправить селекторы и ожидания под удалённые кнопки `+` / `sendToInbox`, новую шестерёнку `SettingsMenu`, кнопку закрепления активной вкладки и палитру в `NodePropsDrawer`;
  - Добавить проверку клавиатурной навигации (`ArrowDown`/`ArrowUp`/`Space`) и оверлея `.row-actions` (ширина `.row-title` или высота строки не прыгает при hover).
- [x] **Синхронизировать документацию (`AGENTS.md`, `README.md`):**
  - В `AGENTS.md` §5 и §11 вычистить дублирующиеся пункты прошлого черновика и зафиксировать новые инварианты: `doc` никогда не удаляется через `tabs.onRemoved`; `hasUserMetadata` защищает вкладку от удаления; `useLiveTabs` фиксирует `ownWindowId` при монтировании; различие между ZIP пространства (неразрушающий импорт в новое пространство) и полным бэкапом (замена БД со страхующим авто-снимком); запуск Firefox E2E через `geckodriver` и особенность snap-путей `~/snap/firefox/common/`.
  - В `README.md` (строго на английском) обновить раздел «What it does» (быстрое закрепление активной вкладки, умная защита вкладок со свойствами, авто-снимки, двухслойный ZIP-экспорт/импорт, клавиатурная навигация, раздельные меню пространства и настроек).
- [x] **Финальная проверка, коммиты и публикация:**
  1. Прогнать `npm run check` (`tsc --noEmit` + все unit-тесты Vitest + сборка Firefox и Chrome);
  2. Прогнать `npm run e2e` (все 7 наборов в Chrome) и новый `npm run e2e:firefox` (реальный Firefox);
  3. Прогнать `npm run screens` на обоих языках и `npx web-ext lint --source-dir .output/firefox-mv3` (0 errors);
  4. Пересобрать релизные архивы `npm run zip:firefox` и `npm run zip:chrome`;
  5. Разбить изменения на чистые атомарные коммиты (проверяя `npx tsc --noEmit` на каждом!), отметить выполненные пункты в `todo.md` и отправить `git push` в `origin/main`.
