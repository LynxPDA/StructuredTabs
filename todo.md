# Итерация 12. Надёжный учёт новых вкладок и «Нераспределённых» (обратная связь из Chrome)

Устраняем три сбоя в учёте вкладок, выявленных на реальной работе в Chrome (и воспроизводящихся в текущей `0.4.1`): дублирование строки при ПКМ «Открыть ссылку в новой вкладке» / `target="_blank"`, ложное вложение ссылок из внешних приложений под текущую вкладку и запаздывание части вкладок в «Нераспределённых» до перезапуска сервис-воркера.

## Принятые решения

- **Источник истины для переходов со страницы — `webNavigation.onCreatedNavigationTarget`, а не `tab.openerTabId`.** Замер в Chrome показал, что все настоящие переходы из веб-страницы (средний клик, ПКМ «Открыть в новой вкладке», `target="_blank"`, `rel="noopener"`, `window.open`) стабильно присылают `webNavigation.onCreatedNavigationTarget` с `{ sourceTabId, tabId, url }`, а открытие ссылки из внешнего приложения (или стороннего `tabs.create`) — никогда, даже если Chrome сам проставил `openerTabId`. Причём `onCreatedNavigationTarget` может прийти в ту же миллисекунду **после** `tabs.onCreated` (уже видно в замере: `tabs.onCreated` при `t=134`, `onCreatedNavigationTarget` при `t=134`), поэтому вложение запускает именно `onCreatedNavigationTarget`, а не `tabs.onCreated`.
- **Право `webNavigation` в манифесте безопасно для подписи AMO и CWS.** Проверено прогоном `web-ext lint` на собранном Firefox-манифесте с `webNavigation`: **0 ошибок**, предупреждений по-прежнему ровно 6 (вендорные). Для unlisted-подписи в AMO никаких дополнительных преград нет; в Chrome Web Store разрешение стандартное (указывается простым обоснованием — отличать переходы по ссылкам со страницы от внешних открытий). `tabs.onCreated` больше не читает `openerTabId` при наличии `webNavigation` (а если API недоступно в среде без него — безопасный откат без падения).
- **Идемпотентность привязки новой вкладки (`attachingTabs` + чтение `url || pendingUrl`).** В Chrome `tabs.onCreated` присылает `url: ""` и непустой `pendingUrl`, поэтому `tab.url ?? tab.pendingUrl` возвращал `""` и отправлял вкладку в `pendingCreate`. Затем два параллельных `tabs.onUpdated` читали `pendingCreate` до его удаления (после цепочки `await` в IndexedDB) и дважды вызывали `attachNewTab`, рождая мёртвый дубль-сироту. Лечится в три слоя: единый хелпер `tabUrl(tab)` через `||`, синхронная блокировка `attachingTabs` на `tabId` до первого `await` и проверка `db.bindings.get(tab.id)` перед вставкой узла.
- **«Нераспределённые» всегда согласованы с живыми узлами и `pendingUrl`.** В `useLiveTabs` читаем `tab.url || tab.pendingUrl || ''`, чтобы ещё не догрузившиеся или восстановленные вкладки не теряли адрес и не маскировались под пустые; а `boundTabIds` строим только по тем `bindings`, чьи узлы реально существуют в `db.nodes` (битая запись в `bindings` больше никогда не спрячет вкладку из Inbox до рестарта воркера).

---

## Этап 1. Убрать дубли вкладок (ПКМ «Открыть в новой вкладке», средний клик, `target="_blank"`)

- [x] **Единое чтение URL и расширение `isBlankUrl` (`src/lib/tab-sync.ts`).**
  1. Добавить хелпер `tabUrl(tab, infoUrl?)` — возвращает первый непустой URL из `infoUrl || tab.url || tab.pendingUrl || ''` (именно `||`, а не `??`, потому что Chrome присылает `url: ""` при заполненном `pendingUrl`).
  2. Расширить `isBlankUrl(url)`: помимо пустой строки, `about:blank`, `about:newtab`, `about:home`, учитывать `chrome://newtab`, `chrome://newtab/`, `edge://newtab`, `edge://newtab/`, чтобы пустая новая вкладка Chrome не пыталась привязываться как реальный адрес до навигации.
  3. Перевести на `tabUrl(...)` все точки в `src/lib/tab-sync.ts` (`attachNewTab`, `onCreated`, `onUpdated`, `pickTabForNode`, `adoptReopenedBookmark`, `attachRestoredRows`).

- [x] **Синхронная защита от гонки и идемпотентность `attachNewTab` (`src/lib/tab-sync.ts`).**
  1. Добавить модульный `attachingTabs = new Set<number>()` и обёртку `attachOnce(tab, sourceTabId, placement)`: проверка и `attachingTabs.add(tab.id)` выполняются **синхронно до первого `await`**, снятие — в `finally`.
  2. Внутри `attachNewTab` первой асинхронной проверкой читать `if (await db.bindings.get(tab.id)) return true;` — это гарантирует, что вкладка, уже зарезервированная `openNewTabInTree` или обработанная параллельным событием, никогда не получит второй узел в `db.nodes`.
  3. В `tabs.onUpdated` забирать запись из `pendingCreate` (`dropPending(tabId)`) **сразу**, до `await getSettings()` и `attachNewTab(...)`, когда URL уже не пуст (если URL всё ещё пуст — оставлять в `pendingCreate` до следующего `onUpdated`).

---

## Этап 2. Точное определение переходов со страницы через `webNavigation`

- [x] **Добавить разрешение `webNavigation` в манифест и типобезопасный доступ (`wxt.config.ts`, `src/lib/browser-api.ts`).**
  1. В `wxt.config.ts` добавить `'webNavigation'` в массив `permissions` (для обеих целей — Firefox и Chrome).
  2. В `src/lib/browser-api.ts` добавить тонкую обёртку `webNavigationApi()` с безопасной проверкой наличия `browser.webNavigation?.onCreatedNavigationTarget` (без жёсткого допущения для тестовых окружений).
  3. Убедиться, что `npx web-ext lint --source-dir .output/firefox-mv3` даёт ровно **0 ошибок** и **6 вендорных предупреждений**.

- [x] **Перевести авто-вложение новых вкладок на `webNavigation.onCreatedNavigationTarget` (`src/lib/tab-sync.ts`).**
  1. Подписаться на `webNavigation.onCreatedNavigationTarget` в `createTabSync()` (до `syncPromise`, синхронно, чтобы не терять события при пробуждении service worker Chrome).
  2. По событию `{ sourceTabId, tabId, url }`:
     - запомнить `{ openerTabId: sourceTabId }` в `pendingCreate` (с записью в `storage.session`, чтобы пережить засыпание воркера на медленной загрузке);
     - дождаться `syncPromise`, получить актуальную вкладку через `browser.tabs.get(tabId)` (в `try/catch`, т.к. вкладку могли закрыть), собрать эффективный URL (`tabUrl(tab, url)`);
     - если URL уже не пуст — сразу вызвать `attachOnce(tab, sourceTabId, placement)` и убрать `tabId` из `pendingCreate`;
     - если URL ещё пуст (`about:blank` в момент `window.open`) — оставить запись в `pendingCreate`, её подхватит ближайший `tabs.onUpdated` с реальным URL.
  3. В `tabs.onCreated` **убрать** автоматическое вложение по `tab.openerTabId`: оставить только `adoptReopenedBookmark(tab)` (когда адрес уже известен и совпадает с единственной спящей закреплённой строкой — например, ссылка из внешнего приложения открыла уже закреплённую задачу в дереве, и она подсветится вместо дубля в Inbox!).
  4. В `tabs.onUpdated` при наличии `pendingCreate.get(tabId)` прикреплять вкладку через `attachOnce`, а при отсутствии — выполнять прежний путь: восстановление по Firefox `sessions` → `adoptReopenedBookmark`.
  5. Проверить поведение на всех сценариях Chrome и Firefox:
     - ПКМ «Открыть ссылку в новой вкладке» / средний клик → вкладывается **1 раз** по `newTabPlacement` (`child` / `sibling` / `inbox`);
     - `target="_blank"`, `rel="noopener noreferrer"`, `window.open()` → вкладывается **1 раз** по `newTabPlacement`;
     - ссылка из внешнего приложения (даже с выставленным Chrome `openerTabId`) → **не вкладывается** в текущую ветку, попадает в «Нераспределённые» (или будит свою спящую закреплённую строку);
     - «+» новая вкладка и ввод адреса руками → в «Нераспределённые» (или будит свою спящую строку);
     - кнопка «+» в тулбаре StructuredTabs (`openNewTabInTree`) → по-прежнему создаёт 1 строку в выбранном месте.

---

## Этап 3. Согласованность списка «Нераспределённые» (`useLiveTabs` и реконсиляция)

- [x] **Исправить потерю вкладок в `src/lib/useLiveTabs.ts`.**
  1. В `toLiveTab` брать адрес через `tab.url || tab.pendingUrl || ''`, а фильтр внутренних страниц применять аккуратно: пустая строка до подгрузки адреса не является системной страницей (или фильтровать только `INTERNAL_URL.test(url)` — при непустом `pendingUrl` вкладка сразу получает корректный URL и заголовок вместо пустой заглушки).
  2. При чтении `db.bindings` в `refresh()` сопоставлять `bindings` с существующими ключами `db.nodes` (`bulkGet` / `primaryKeys` узлов — лёгкий индексный проход): если в `bindings` застряла битая ссылка на удалённый узел, не прятать такую вкладку из «Нераспределённых».
  3. Проверить работу `ownWindowRef` при старте side panel в Chrome: если `windows.getCurrent()` при раннем монтировании вернул `null` или окно сменилось (открытие панели / возврат после сна), повторно резолвить окно без застревания на неверном `windowId`.
  4. Убедиться, что при монтировании панели после пробуждения сервис-воркера (когда `BroadcastChannel` из `reconcileBindings` мог пройти до подписки панели) повторная синхронизация не оставляет панель на устаревших `bindings` (убедиться, что `reconcileBindings` шлёт `broadcastChange()` в конце, а `useLiveTabs` обновляется и по `onCreated`/`onUpdated`, и по `visibilitychange`, и по первому проходу `refresh()`).

---

## Этап 4. Тесты (unit + реальный Chrome E2E + Firefox E2E)

- [x] **Расширить `tests/fake-browser.ts` и `tests/tab-sync.test.ts`.**
  1. В `tests/fake-browser.ts` добавить `webNavigation.onCreatedNavigationTarget` (`FakeEvent`) в `FakeBrowser.api`.
  2. Обновить существующие тесты в `tests/tab-sync.test.ts` (где имитируется открытие дочерней вкладки со страницы — эмитить `onCreatedNavigationTarget`), и добавить целевые регрессионные тесты:
     - **Гонка дубля (баг №3):** `onCreated` с `url: ""`, `pendingUrl: "https://..."` + два одновременных (без `await` между ними) `onUpdated` → в `db.nodes` ровно **1** дочерняя строка и **1** привязка (проверить обратным ходом!).
     - **Внешнее приложение (баг №2):** `onCreated` с `openerTabId` от структурированной вкладки, но **без** `onCreatedNavigationTarget` → строка в дереве **не создаётся**, вкладка остаётся свободной в «Нераспределённых».
     - **Внешнее приложение открыло закреплённую закладку:** `onCreated` без `onCreatedNavigationTarget`, но адрес совпадает со спящей закреплённой строкой → будит её вместо дубля.
     - **Порядок событий:** `onCreatedNavigationTarget` приходит **до** `onCreated`, **после** `onCreated` (с `pendingUrl`), и при `about:blank` с поздним `onUpdated` → во всех трёх вариантах ровно **1** строка под нужным родителем.
     - **Режим `newTabPlacement: 'inbox'` и `'sibling'`:** с `onCreatedNavigationTarget` оба режима работают как раньше.
     - **Битый `binding` (баг №1):** вкладка с `binding` на несуществующий узел не прячется из свободных.
  3. Добавить проверку `webNavigation` в `tests/manifest.test.ts` (опционально) и убедиться, что все 382+ тестов зелёные.

- [x] **Добавить регрессию в реальный Chrome E2E (`scripts/e2e-tabs.mjs` или отдельный блок).**
  1. На локальном HTTP-сервере открыть страницу внутри дерева, кликнуть ссылку **средней кнопкой** (эквивалент ПКМ «Открыть в новой вкладке») и ссылку с **`target="_blank"`** → проверить, что для каждой появилась **ровно 1** дочерняя строка (а не 2!) и 1 привязка.
  2. Создать вкладку программно с `openerTabId` родителя (имитация Chrome при открытии ссылки из внешнего приложения, без `onCreatedNavigationTarget`) → проверить, что она **не вложилась** в дерево, а появилась в «Нераспределённых».
  3. Проверить в Firefox E2E (`npm run e2e:firefox`), что переход со страницы и базовый жизненный цикл вкладок с `webNavigation` работают без ошибок.

---

## Этап 5. Проверки, документация и отметка в плане

- [x] **Полный прогон проверок.**
  1. `npm run check` (типы, все unit-тесты, сборки Firefox и Chrome).
  2. `npm run deploy` и `npm run deploy -- --verify`.
  3. `npm run e2e` (все наборы Chrome, 0 падений) и `npm run e2e:firefox`.
  4. `npx web-ext lint --source-dir .output/firefox-mv3` — **0 ошибок**, ровно **6** предупреждений.

- [x] **Обновить документацию.**
  1. `README.md` — кратко упомянуть право `webNavigation` (зачем нужно: отличать ссылки со страницы от внешних приложений), если есть раздел про разрешения/приватность.
  2. `docs/ARCHITECTURE.md` — описать переход на `webNavigation.onCreatedNavigationTarget` и защиту `attachingTabs` / `tabUrl`.
  3. `AGENTS.md` — добавить в «Ловушки» правило про `tab.url || tab.pendingUrl` (не `??`), синхронную блокировку `attachingTabs` до первого `await`, и почему `openerTabId` нельзя использовать для детекции дочерних ссылок.
  4. Отметить выполненные пункты в `todo.md` отдельным коммитом.

---

## Итог

Итерация 12 выполнена: три сбоя учёта вкладок из Chrome закрыты, и у каждого есть регрессионный тест, падающий на старом коде.

- **Дубль строки (ПКМ «Открыть ссылку в новой вкладке», `target="_blank"`).** Две причины, обе замерены в живом Chrome. Первая — `tab.url ?? tab.pendingUrl`: Chrome присылает `url: ""` вместе с реальным `pendingUrl`, `??` сохранял пустую строку, и `nodeFieldsForTab`/`bindingFor` затирали адрес только что созданной строки. Вторая — гонка: `onCreated` и несколько `onUpdated` в одну миллисекунду доходили до вставки, пока первый ждал IndexedDB. Лечится `tabUrl()` через `||`, синхронным `attachingTabs` до первого `await` и проверкой `db.bindings.get` перед вставкой. Обратный ход: без защиты тест падает на `ConstraintError` — на том самом месте, где в браузере появлялся дубль.
- **Ссылки из внешних приложений.** `openerTabId` больше не повод создать строку: Chrome ставит его и на запуск из Telegram/терминала. Авто-вложение переехало на `webNavigation.onCreatedNavigationTarget` — единственный признак настоящего перехода со страницы (проверено на среднем клике, `target="_blank"`, `rel="noopener"`, `window.open`). Внешний запуск остаётся в «Нераспределённых», но по-прежнему будит свою спящую закреплённую строку.
- **Право `webNavigation`.** `web-ext lint`: 0 ошибок, 6 предупреждений — те же вендорные, что и до правки. Для AMO и CWS разрешение стандартное.
- **«Нераспределённые».** `useLiveTabs` читает `url || pendingUrl`, а `boundTabIds` игнорирует привязки, чьих строк уже нет: битая запись больше не прячет вкладку из Inbox до перезапуска воркера.

**Метрики:** 385 тестов / 31 файл; e2e Chrome 13 наборов / **228 проверок** / 0 падений; Firefox E2E passed (три прогона подряд); `web-ext lint` 0 ошибок / 6 предупреждений; `deploy --verify` — артефакты актуальны.

**Найдено при отладке:** `bindTab` затирал адрес пустой строкой из `info.url` — из-за этого строка создавалась без URL, и следующий `onUpdated` не мог найти пару. Это и была настоящая причина дубля, а не только гонка.
