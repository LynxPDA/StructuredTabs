# Architecture

How StructuredTabs is put together and why. Intended for anyone changing the code; the product itself is described in `README.md`, and the rules an AI agent must follow live in `AGENTS.md`.

## Shape of the extension

StructuredTabs is a WebExtension built with WXT, React 19 and TypeScript, producing MV3 builds for Firefox and Chromium from one source tree. There is no backend: the whole product is a database, a sidebar panel and a note page.

```text
┌──────────────── browser ────────────────┐
│  side panel (native, ours)              │
│    React tree  ←→  IndexedDB            │
│  tabs  ──────────→  background worker    │
│                    (tab events → data)  │
│  note page (own tab, /editor.html)      │
│    TipTap  ←→  IndexedDB                │
└─────────────────────────────────────────┘
```

Three entry points:

| Entry point | Role |
| --- | --- |
| `entrypoints/background.ts` | Listens to `tabs.*` and `windows.*` and keeps the database in step with the browser. Holds no UI. |
| `entrypoints/sidepanel/` | The tree, toolbar, Inbox, properties cards and dialogs. |
| `entrypoints/editor/` | One note as a full page, opened in its own browser tab. |

The panel is the browser's **native** sidebar (`sidebar_action` on Firefox, `side_panel` on Chromium). Extensions cannot resize it, so the panel is responsive inside whatever width the user drags to. No content-script overlay is used: that would break on `X-Frame-Options`, CSP and internal browser pages. `browser_specific_settings.gecko_android` is deliberately absent from the manifest: its presence is the declaration of Android compatibility, not its absence — with the section the add-on is offered on Firefox for Android, where a sidebar does not exist and the extension would be an invisible background worker. The absence costs one benign `web-ext lint` warning (the seventh), which is exactly the message we want published. The Chromium hotkey stays open-only: `sidePanel.close()` arrived in Chrome 141 and the declared floor is 138, so `Alt+Shift+S` closes the sidebar in Firefox and only opens the panel in Chromium; raising the floor for one convenience is not worth it.

The workspace's own origin means the note page, the panel and the background worker all talk to the same IndexedDB database, named `structuredtabs`. No messages carry data between them; they read and write the same tables. `lib/sync-channel.ts` only broadcasts "something changed" so a live query re-reads, through one shared `BroadcastChannel` per context rather than one per write.

The store asks for persistent storage on boot (`navigator.storage.persist()`). `unlimitedStorage` raises the quota but leaves the store in the default `best-effort` bucket, which the browser may still clear under disk pressure; with the permission in place the request resolves without a prompt.

## Data model

Dexie (IndexedDB) with six tables:

| Table | Key | Contents |
| --- | --- | --- |
| `workspaces` | `id` | Independent trees: "Work", "Side project". |
| `nodes` | `id` | The tree: folders, tab rows and note rows, in one table with a `type` discriminant. |
| `docs` | `id` | Note bodies. Separate from `nodes` so the tree query never loads markdown. |
| `bindings` | `tabId` | Which browser tab a node currently is. Derived data, always rebuildable. |
| `meta` | `key` | Settings. |
| `jiraConnections` | `id` | Jira credentials. Deliberately outside the backup. |

Invariants that the schema cannot express and the code must maintain:

- **Order is a fractional index.** `order` is a base62 key from `fractional-indexing`, so moving a row rewrites one key instead of renumbering its siblings. Keys are compared by code unit (`compareOrder`), never with `localeCompare`: locale collation interleaves `A`/`a` and corrupts the tree.
- **`tabState` is the source of truth for "is it open", and only `tab` rows have one.** `saved` means no browser tab is bound; `active` and `discarded` mean one is. A `doc` row is never open or sleeping: its browser tab is the extension's own note page, and writing its lifecycle onto the note promised the tree a grey note that could never be opened and a green dot on a sleeping page. Writers set the field only on `tab` rows; `restoreBackup` drops a legacy copy carried by an old archive, and an old profile that still has one is ignored by the type guards.
- **One node ↔ one live tab.** The invariant lives in `bindTab()` rather than in a unique index: re-binding inserts the new row before removing the old one, so a `&nodeId` index would reject a legal sequence. The whole of `bindTab()` runs inside one `rw` transaction over `nodes` + `bindings`, so a panel click and a worker event binding the same node serialise and the loser sees the winner's row — reading the old binding outside the transaction made one node own two tabs under two writers.
- **A node may exist without a tab, a tab never without a node.** Rows are created by filing an existing tab or by opening one from the tree.
- **`backupVersion` is not the extension version.** It tracks the JSON archive format only, and rises when a stored field is removed or renamed.

## Tab lifecycle

The background worker is the only place that writes in response to browser events. `lib/actions.ts` holds the same rules for the UI, so both paths go through one set of mutations.

**A link on a page, not a launch by another application.** `webNavigation.onCreatedNavigationTarget` is the only signal that a new tab came from a link the user clicked. `tab.openerTabId` looks like the same thing and is not: Chrome also sets it when a chat client or a terminal opens a URL in a running browser, which is why one link could land nested under whatever tab was in front and another stay free depending on the program that opened it. `onCreatedNavigationTarget` fires for every in-page navigation (middle click, "open link in new tab", `target="_blank"`, `rel="noopener"`, `window.open`) and is silent for an external launch. The target event may arrive in the same millisecond as `tabs.onCreated`, so it parks `{ openerTabId: sourceTabId }` in `pendingCreate` before any `await` and creates the row itself once the tab has an address; `tabs.onCreated` never files from `openerTabId`. The park is mirrored into `storage.session`, because Chromium stops the worker after about thirty seconds of idleness and an in-memory map dies with it.

**One tab, one row.** `attachingTabs` is a synchronous guard checked before any `await`: Chromium sends `onCreated` followed by several `onUpdated` events in the same millisecond, and two of them reached `attachNewTab` while the first was still awaiting IndexedDB — the table had no binding yet, so the second insert looked legal and left a row that belonged to no tab. The guard is released in `finally`, and `attachNewTab` also returns early when a binding already exists, which covers the row `openNewTabInTree` reserves before the browser reports the tab.

**Tab created.** `tabs.onCreated` may not know the URL yet: both engines can report `about:blank` and deliver the real address in a later `onUpdated`. Chromium also reports a tab a middle click just created with `url: ""` while the address sits in `pendingUrl`, so the address is read as `info.url || tab.url || tab.pendingUrl` — with `??` the empty string survived and the row was written addressless. Placement follows `settings.newTabPlacement`, read per navigation-target event — and while a parked tab resolves its URL — so switching the mode needs no restart. An address that arrives this way for a tab with no opener and no session value is a bookmark the user reopened, which `adoptReopenedBookmark` handles from `onUpdated` as well.

**Tab updated.** Title, address and favicon follow the live tab for every row of type `tab`, pinned or not. A `doc` row is the exception and it is load-bearing: its browser tab is this extension's own note page, so copying the tab's address back would make a sleeping note reopen whatever the user navigated to inside it. `favIconUrl` arrives on its own event after the page loads, and `changeInfo` does not carry it reliably, so the code reads `tab.favIconUrl` — state, not a diff. A pinned row keeps `binding.lastKnownUrl` up to date so it can reopen where the user left off, but never freezes `node.url` or the title: the pin keeps the row, not the page. Only `customTitle`, typed by a human, outranks the tab.

**Tab removed.** A row resolves in one of three ways:

- Pinned (`lockUrl`) or carrying user metadata (`inlineNote`, `customTitle`, `labels`, dates, status) — the row stays, greyed out, at the last known address.
- Otherwise — the row is deleted and its children are lifted to its parent.
- Node types `doc` and `folder` are never deleted by a tab closing. The note page is a real tab bound to its row, so this distinction is load-bearing.

Deleting from the tree closes the tab, and `deleteNode` removes the binding **before** calling `tabs.remove`: the removal event then arrives for a row that is already gone. `deleteNode(cascade=false)` is unreachable from the panel, which always cascades, but stays as a tested part of the action API; removing it would gain no user-facing behaviour.

**Restart.** Every tab gets a new id. Firefox restores the mapping through `sessions.setTabValue`; Chromium falls back to matching open tabs by normalised URL, resolving duplicates by `lastKnownIndex`. Unmatched live rows become closed rows; nothing is dropped. Every pass runs on one module-level chain: boot, panel-open and worker-wake passes queue behind each other, because two passes reading the tab strip at their own starts could see pre-restore and post-restore state in the wrong order and rewrite the bindings to the older one. `runtime.onStartup` waits for the boot pass before reconciling. A pinned bookmark whose restored tab is already `complete` is measured reality, not a hypothesis: a restored tab finishes before the woken worker registers its listeners, no tab event ever delivers the pair, and the bookmark sat grey while its own page showed unbound in the Inbox. The boot pass therefore reapplies the lifecycle rule to the leftovers using its own free-tab snapshot — exactly one sleeping locked row on an address, exactly one still-free tab on that address, same `autoBindOnRestore` setting; unlocked sleeping rows are not bookmark candidates, and anything looser binds nothing.

**Tab activated.** Switching tabs records `lastAccessedAt` and nothing else: a note page is not closed when the user moves to another tab, because leaving a note to check something and returning to it is normal reading. Closing a note page — by the user or by deleting its row — removes only the binding; the `doc` row and its `docs` body survive, and a click reopens the note.

## Notes

A note is a row of type `doc` plus a `docs` record holding markdown. The tree stores only the title and denormalised task counters (`tasksTotal`, `tasksDone`) so it can render a `3/5` badge without parsing bodies.

Clicking a note opens `/editor.html?docId=…` in a new browser tab, or focuses the one already open. The editor offers Visual, Markdown and Split modes and serialises back to plain `.md`, so the database never holds editor-specific JSON. TipTap lives only in the editor entry point: importing it into the panel would grow that bundle from ~90 kB to ~1.5 MB. The page waits for the `docs` row before mounting either editor, because TipTap maps the selection of a late `setContent` to the end of the inserted range and the caret landed at the bottom of a long note; the visual editor then focuses `'start'` and the sync effect skips its first round-trip comparison, since the markdown serialiser trims a trailing newline and a comparison against the mount value would replace the whole document and move the caret again. In the visual editor a plain click stays with ProseMirror so the caret lands in a link's text; Ctrl/Cmd-click is handled by a module-level `handleClick` in `editorProps` (kept referentially stable, because `@tiptap/react` compares options by reference and a fresh object calls `setOptions` → `view.setProps` + `updateState`, resetting the selection). It resolves the `link` mark at the position, falls back to `a[href]` inside the editor, checks the protocol through the Link extension's `isAllowedUri`, opens the address with `browser.tabs.create` inside `try`/`catch` (Chromium throws synchronously on a rejected URL) and returns `true` so the selection stays put. TipTap's own `openOnClick` is off: it has no modifier semantics and calls `window.open`. Links in `MarkdownView` render through an `a` component with `target="_blank"` and `rel="noopener noreferrer"`, so following one in the split preview opens a new tab instead of navigating the editor page away; the component overrides drop react-markdown's `node` prop before it reaches the DOM.

The page writes a draft on `flush()` at `pagehide`, `beforeunload` and `visibilitychange`, because a tab can be closed, discarded or hidden at any moment; without that, the last paragraph was lost. `flush()` itself is synchronous and starts an asynchronous write, and a dying document is not guaranteed to live until IndexedDB commits, so every change is additionally mirrored synchronously into a per-document cache in `localStorage` (`lib/draft-cache.ts`, synchronous by contract — an async cache would die exactly as often as the transaction). On load the cache wins only when it is newer than the `docs` row (equal timestamps still win when the texts differ, since the cache belongs to a later keystroke in the same millisecond), the newest write always wins because `localStorage.setItem` completes inside the call, and the entry is cleared only when the cache still holds the text that verifiably reached IndexedDB — a keystroke typed during the write must survive. Quota errors are swallowed: the database copy still exists.

GFM tables are the storage format, so merged cells are deliberately absent: Tiptap can render `colspan`, but the markdown serialiser writes `| AAA<br>BBB |` and the merge is gone after a reload. A feature that silently loses its result is worse than a missing one.

## UI structure

`App.tsx` holds the state that spans components (selection, filter, dialogs, the properties card) and passes actions down. `TreePanel` renders rows, `TreeRow` is one row and its expanded card, `InboxPanel` lists unfiled tabs. Everything else is a popover, menu or dialog.

- **Drag and drop** uses Pragmatic DnD. Dropping in the middle third of a row re-parents, the outer thirds reorder. Between the panel and the note page there is no shared DnD state, so a native `dataTransfer` payload carries the node id.
- **Popovers** are rendered through `createPortal` into `document.body` with coordinates from the anchor's `getBoundingClientRect`, flipping left and up when space runs out. Positioning them in flow with CSS ties them to the wrong box and they get clipped by ancestors. See [Popovers](#popovers).
- **The toolbar's two menus toggle from their own buttons.** `WorkspaceMenu` and `SettingsMenu` close on a `mousedown` outside themselves, and the trigger button is outside them too — so the `mousedown` shut the menu and the `click` that followed reopened it, and the button never closed what it had opened. Both menus take an `anchorRef` and ignore clicks inside it, which leaves the button's `onClick` as the only thing deciding the state.
- **The accent stripe never moves a row.** Every row reserves the same 3px flex slot for the stripe (`GRID.stripe` in `lib/layout.ts`); `rowPaddingLeft(depth)` depends only on nesting depth, and `jiraBlockOffset(depth)` has no accent arguments. An inherited colour changes opacity only and does not narrow the stripe, so a coloured row, an inherited colour and a plain row share one title x and one Jira block frame. `accentInset` and `.row-accent.is-inherited { width: 2px }` are gone for the same reason.
- **Reveal the current tab, never follow it.** The toolbar's locate button is driven by a pure availability check: an active tab needs either a binding to an existing node or a visible Inbox row, so internal and empty tabs leave the button disabled. On click `resolveActiveTabTarget` reads the binding and node straight from IndexedDB; a missing binding or deleted node sends the tab to the Inbox. For a bound node `isolateFolderPath` opens only its ancestors and collapses every other folder of that workspace in one `rw` transaction over `nodes` (writing only folders whose `collapsed` value changes), the workspace switches if needed, search and all filters (including the colour filter) clear, and a one-shot token request lets `TreePanel` clear the local folded Jira block, wait for `[data-node-id]`, scroll it into view and focus it after `selectOnly`. For an unbound visible tab the Inbox opens and its `[data-tab-id]` row is selected and focused, with the Inbox selection (local state) replacing whatever batch was selected there. There is no automatic follow mode and no setting for one: changing browser tabs moves nothing until the button is pressed.
- **Filtering is local and AND-combined.** `isOverdue(node)` is the single predicate shared by the row badge, the properties card and the `overdue` quick filter. `matchingFilterIds` is the pure tree-filter calculation: it keeps nodes matching every quick filter and the effective accent from `resolveAccents` (an inherited colour is visible, so it filters the same way), then adds ancestors. `accentFilter` lives in `App` state next to the quick filters and query and is deliberately not stored in `Settings` or backups. The colour control is one compact button showing the chosen hue or a palette glyph; its popover is portalled with an outside-click and Escape path, and `Reset` clears both quick chips and colour.
- **The Inbox is a strip, not a mode.** It is always at the bottom of the tree and folds to its one-line header (`settings.inboxOpen`); the toolbar button that hid it entirely is gone, because a hidden list with no way back read as a missing feature. A plain click on a row switches to that browser tab and focuses its window, and `settings.inboxClickActivates` turns that off for a user who is filing a batch. Modified clicks only ever paint the selection.
- **The sidebar is a per-window document.** `useLiveTabs` caches the window id in `ownWindowRef` after the first `windows.getCurrent()` read: a sidebar cannot move to another window, so the cached id does not go stale while the panel stays open, and later refreshes need no window lookup.
- **Dialogs** are ours (`useDialog`), never `window.confirm`: Firefox remembers "never ask again" for native dialogs forever, so one tick would break every deletion.
- **Theming** is `color-scheme: light dark` plus one `@media (prefers-color-scheme: dark)` block that only redefines variables. There are no separate themes to maintain, and no literal colours in components — only the variables in `:root`.
- **Icon sizing follows one scale.** A 16px glyph in a 28px square with 2px between them is Material's compact density: steps of four, a target big enough to hit, and a bar that stays one row. Anything smaller reads as a row of dots rather than a set of tools, which is what the note toolbar looked like at 13px in a 22px button.
- **Focus rings are `:focus-visible` only.** A mouse click should not outline the button it pressed. Screenshots need the ring removed explicitly, because a scripted click counts as keyboard focus in Chromium.
- **Strings** go through `t()` from `lib/i18n.ts`. Both dictionaries are typed by one `TranslationKey` union, so a key present in one language only is a compile error rather than a blank label at runtime. Manifest strings use `_locales/{en,ru}/messages.json` instead, because Chrome substitutes them before any script runs.
- **Each document resolves the language itself.** The panel and the note page are separate documents with separate `navigator.language` values, so a choice stored in `settings.language` is applied by both, not inherited from whoever opened the other. `'auto'` reads the browser locale; an explicit choice wins on every page.

## Popovers

Every floating panel — the accent palette, the colour filter, the month grid, the table menus — is rendered with `createPortal` into `document.body` and placed from its anchor's `getBoundingClientRect()`, re-measuring on scroll and resize and flipping at the right and bottom edges. Parented to the row or the card, they were clipped by the scrolling tree and the properties pane, which have a reason to hide what sticks out of them.

## Jira

A folder can mirror a JQL query. Connection details live in `jiraConnections`, which is excluded from backups because it holds tokens.

Two auth modes exist: the browser session (SSO cookies) and a personal access token. There is deliberately no user-and-password mode — a password would sit in the database and travel in a header on every request, while a token does the same job and can be revoked and scoped. Schema version 4 deletes the fields a profile may still carry and moves such a connection to the session mode; the client builds no `Authorization` header for anything but a token, so a stray field cannot leak a password even if it reappears. Host access is optional (`optional_host_permissions`) and requested when a connection is saved, since an on-premise instance has an address only the user knows.

`ensureHostPermission` calls `permissions.request` as its first statement. Firefox drops the user-input flag on the first `await` inside a click handler, so a `contains` check before the request made every prompt fail with `permissions.request may only be called from a user input handler`; both engines answer `true` silently when the origin is already granted, so the check bought nothing. `hasHostPermission` exists for places that are not a click.

An attached folder has two zones. Everything without `jiraIssue` — notes, subfolders, ordinary tabs — is the user's, sits on top and is never touched by a refresh. Everything with `jiraIssue.folderNodeId` pointing at the folder is the block below the `Jira · N` separator: a mirror whose contents and order are the query's answer, not the tree's. The separator folds the block shut without folding the folder's own rows.

The block is strict. Its composition and `ORDER BY` come from the query, and a refresh writes exactly that order between the last hand-made row above it and the first one below; an issue that drops out of the result leaves the block. Hand-made rows are free to sit on either side of the block — a note under the answers is a remark about the result — and the rows below act as the block's ceiling, so a refresh cannot climb over them. The alternative — keeping vanished issues as `stale` and remembering keys the user deleted (`dismissedKeys`) — meant the list slowly filled with rows no query returns and two ways to remove a row with opposite outcomes. An open tab is never closed by that removal: the binding goes, the page stays, and it reappears in the Inbox, where the user can file it again if the deletion was not what they meant.

Matching is by key across the whole workspace, so one issue is always one row; a row filed into a subfolder comes back into the block rather than duplicating. A changed `statusCategory` wins over the local status — a `done → new` reopen used to stay `done` forever. `customTitle`, `inlineNote`, `color` and both dates are never written by a refresh.

**The status belongs to the board.** A synced row's status is read-only: the dot in the row is an indicator, and the card shows the workflow column as one chip that cannot be clicked. A local override would either be replaced by the next refresh or quietly disagree with where the work is.

**The dot takes Jira's colour, not a local one.** Four local states cannot name 260 workflow columns, but `fields.status.statusCategory.colorName` is in every search answer already, so no extra request is made. Two naming schemes coexist — recent versions report `default`/`inprogress`/`success`/`removed`, older ones the colour itself, `blue-gray`/`yellow`/`warm-red` — and `STATUS_COLORS` covers both, collapsing them onto five theme hues. `done` is painted green whatever the column is called. Nothing else is inferred from the name, and that rule took two attempts to settle. Matching names like "Blocked" first turned ordinary queues red — "Unblocked", "Threshold review" and "Awaiting review" all contain a stop word — so the patterns were tightened to whole words. That fixed the false reds but not the real complaint: on a board where "On Hold" means parked, a name-based rule still painted the row red over the grey the board shows, and two queues in the same category came out different for a reason nothing on screen explained. A marking beside the dot did not help either — at 8px a ring reads as a red dot. The rule is now the plain one: the dot shows what the board says, or stays neutral when the board sent no colour, and a synced row never claims a colour Jira did not send. `statusFromIssue` likewise reads the three categories and nothing else; the local `blocked` state remains a manual choice for rows the user owns.

**Tabs open in the ordinary profile, and that is deliberate.** A workspace could name a Firefox container for its tabs, and a row remembered the container it was captured in. Both are gone. The setting could not do what its name suggested: the panel is `sidebar_action` and lives in chrome, so it has no container of its own, and `Tabs.create` in Firefox inherits the container from the *opener tab*, not from the page that asked — `#createTab` in `Tabbrowser.sys.mjs` reads `openerTab.userContextId`, and `ext-tabs.js` only supplies `openerBrowser` when `openerTabId` is passed, which the tree never did. So the setting was the only thing that put a tab into a container, and without it every tab lands in `firefox-default`. That is documented behaviour rather than an accident, and a container preference that needs explaining is worse than none. `cookies` and `contextualIdentities` left the manifest with it: reading every site's cookies is not a permission to keep for a feature that no longer exists. The archive format moved to version 2 so an older file is read without the dropped ids.

**The status name is not a verdict.** Jira has only `new`, `indeterminate` and `done`, so "stuck" is never a category — and the name cannot stand in for one, because the same words mean different things on different boards. An earlier build shipped name matching for it, twice: first as a substring test that turned "Unblocked", "Threshold review" and "Awaiting review" red, then as whole-word patterns plus Cyrillic stems that still painted a grey "On Hold" column red. Both versions made the extension disagree with the board it mirrors. The pattern table and the stored `blocked` flag are gone; `dotColor` reads `remoteStatusColor` and nothing else.

**Dates are the user's own.** Jira Server has no built-in start or end field: both are `customfield_<n>` ids that differ per installation, and on a real server two different fields can share the name `End date` while the Gantt fields come first in the JSON. Discovery by name was tried and removed — it locked a field with somebody else's date, and a wrong lock is worse than no sync. So neither date is requested, written or marked read-only: `Start date` and `Due date` are always editable and survive every refresh, including an issue whose own `duedate` is set.

Reorder writes in two passes. `nodes` carries a unique index on `[workspaceId+parentId+order]`, and a row's new key is usually the one its neighbour still holds, so a single pass fails with `ConstraintError`; the block is parked on `~`-prefixed throwaway keys first, then given the final sequence. For the same reason a child lifted out of a deleted issue is appended to the folder rather than keeping an order that already belongs to a sibling.

Width and identity of the block are enforced at the edges: block rows offer no bin, no lock and no tree drag (`canDrag: false`; the native `dragstart` stays so a row can be dropped into a note as a link), accept no drop, and the bulk actions skip them. A sleeping block row's address is restored to `/browse/<key>` on each refresh — the row is a card for an issue — while an open tab keeps whatever the user pointed it at.

## Exchange formats

Two different operations, often confused:

| Action | File | Effect |
| --- | --- | --- |
| Export workspace | ZIP with `structuredtabs-workspace.json` plus `.md` files | Obsidian-friendly; importing always creates a **new** workspace next to the existing ones. |
| Full backup | ZIP or JSON with `structuredtabs-backup.json` | Replaces the whole database, after an explicit confirmation. |

Neither carries `bindings` (tab ids are meaningless after a restart or on another machine) or `jiraConnections` (tokens). A restore validates the entire file with `parseBackup` before writing the first row, and marks every restored tab row `saved`.

Import and export change in the same commit. A field written to the archive but not read back is a silent data loss: `frontMatter` once wrote `start`, `due`, `status` and `labels` while `planImport` ignored them. A leading `---` block is a header only when every line inside it is `key: value`; a real horizontal rule makes the block body text, which is what the old reader wrote the first row of a note away for. The reader consumes both newlines after the closing delimiter, because the writer emits `---\n\n` and a reader eating one leaves a blank line to accumulate per export-import cycle.

## Build and release

Development runs on `develop`; `main` holds shipped states and the project card. Because every AMO submission burns a version number permanently and Chrome rejects semver pre-release suffixes in `manifest.version`, no push bumps or tags on its own, and versions stay plain `MAJOR.MINOR.PATCH`.

WXT generates the manifest and drives Vite, reading `manifest.version` directly from `package.json` (`tests/manifest.test.ts` keeps `package.json`, `package-lock.json` and the generated manifest aligned). `scripts/deploy.mjs` is the canonical way to produce what a user installs: it compiles, runs the tests, builds both targets and writes both archives, then fails if any artefact is older than `src/`. Every push to `develop` or `main` runs `.github/workflows/ci.yml` (`npm run deploy` plus `web-ext lint` with zero AMO secrets). Both the release script and the workflows enforce the lint budget through `lintBudgetProblem` in `scripts/release.mjs`: zero errors and exactly the known warnings counted by code (six vendor `UNSAFE_VAR_ASSIGNMENT` plus one `KEY_FIREFOX_ANDROID_UNSUPPORTED_BY_MIN_VERSION`), so an unrelated warning cannot hide under the total.

Features go through two gates before a version is spent: automated checks on `develop`, then manual verification of the unpacked builds that `npm run deploy` leaves in `.output/`, on whatever machine the reviewer uses. Once approved by hand, `npm run release` is the single command that cuts a release: it prints the commits since the last tag and the version they imply (`feat`/`!` → minor, `fix`/`perf` → patch, `1.0.0` explicit only), asks for confirmation, then updates `package.json` and `package-lock.json`, runs `deploy` and `web-ext lint`, commits `chore(release): X.Y.Z` on `develop`, fast-forwards `main`, creates annotated tag `vX.Y.Z` and pushes `develop`, `main` and the tag. `release:plan`, `release:prepare` and `release:publish` expose the same steps separately, and `--yes` skips the prompt for scripted use — without a terminal and without `--yes` the command refuses rather than guessing.

Signing is an AMO round trip: `scripts/sign-firefox.mjs` uploads the archive with its sources, waits for the signed file and reads the id and version back **out of it**, failing if either disagrees with the build. `--approval-timeout=0` must not be used — in that mode web-ext skips the download and returns without a file.

Pushing a `v*` tag runs `.github/workflows/release.yml`, which checks that the tag matches `package.json` and sits on `main`, runs typecheck, unit tests and `web-ext lint` before touching AMO, signs with repository secrets and publishes a release. Asset names carry no version so that `/releases/latest/download/…` is a stable address; the version stays inside each `manifest.json` and in the tag.

An unlisted build cannot update itself. AMO rejects any manifest declaring `update_url` (`MANIFEST_UPDATE_URL`, "not allowed for Mozilla-hosted add-ons"), and without it Firefox only looks for updates among listed versions, which an unlisted add-on does not have. A new version is installed by opening its `.xpi`; the stored tree survives because the add-on id, which the data is filed under, does not change.

## Testing

Three layers, each covering something the others cannot:

- **Unit tests** (vitest) run against a real IndexedDB implementation (`fake-indexeddb`) and an in-memory browser shim, so tab lifecycle, restart reconciliation and binding invariants are exercised as written rather than mocked away.
- **Chrome end-to-end** (Puppeteer, real extension) covers placement, Inbox, notes, selection, properties, filters and colour, reveal, calendar, Jira against a local stub and close semantics. Gestures are replayed with `page.mouse`: a synthetic `DragEvent` never reaches Pragmatic DnD. The suites are independent — separate Chrome, separate profile, separate extension id — so `scripts/e2e-all.mjs` runs them several at a time behind `npm run e2e`; the wall time went from the sum of fifteen browser boots to the longest single suite (~50 s). `npm run e2e:each` keeps the old serial order for hunting a flaky check.
- **Firefox end-to-end** (geckodriver) is the only place the native sidebar and the MV3 event page are real. It also catches bugs Chromium hides — a text input inside a `draggable` ancestor cannot be selected in Firefox but can in Chrome — and it measures the editor opening at the start and the Ctrl+click link, where WebDriver needs the Control key held in its own action source so the pointer source does not drop the modifier.

Screenshots are generated, never hand-made: `npm run screens` loads the built extension into headless Chrome, seeds a demo tree and captures the panel at sidebar width. They are a visual smoke test, so they are meant to be looked at, not just produced. Screenshots under `docs/screens/` are ignored by git; the ten in `docs/img/` are the English set shown on the README, produced by `npm run screens -- --lang=en --out=docs/img`.

The language flag is not cosmetic. The first-run workspace is named by whichever context boots first — usually the background worker — and that context reads its own `navigator.language`. `--lang` and `evaluateOnNewDocument` reach pages only, so on a Russian machine an English panel still got a workspace called «Работа». Passing `LANG`/`LANGUAGE` in the launch `env` is what reaches every context, and it is also how the note page and the panel were found to disagree: both now resolve `settings.language` through `resolveLanguage()`.
