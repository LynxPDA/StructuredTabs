# StructuredTabs

Code and documentation: <https://github.com/LynxPDA/StructuredTabs>. Licensed under Apache-2.0.

A Jira Structure-style tab manager for Firefox (primary) and Chromium browsers. Folders, pinned addresses and Markdown notes live in the native browser sidebar, next to the page you are working on.

## What it does

- **A structure tree in the sidebar.** Folders nest to any depth and hold tabs and Markdown notes side by side. Drag rows to reorder or re-parent them: dropping in the middle third of a row nests, the outer thirds reorder.
- **Two kinds of tab rows.** A pinned row (`lockUrl`) is a bookmark: closing its browser tab leaves the row in the tree, greyed out, reopening the last address the tab was on. An unpinned row is just a live tab, so closing it drops the row and lifts its children. One lock glyph on the row both shows and toggles the state. A pin keeps the row, never the page: the title and the address always follow the live tab, so a row filed on an error page fixes itself once the page loads, and a chat tab pinned on one channel follows you into the next one. Deleting from the structure always closes the browser tab.
- **Markdown notes.** Any folder can hold `.md` files. A note opens as its own page on the right, next to the site you are reading, in Visual, Markdown or Split mode, with clickable `- [ ]` checkboxes and autosave. Clicking the same note again focuses its page instead of opening a second copy. Tables are asked for by size (a grid, or type the numbers for anything larger) and afterwards the same button — or a right click inside the table — offers adding and removing rows and columns, a header toggle and deleting the table. Merging cells is deliberately absent: a GFM table has no merged cells, so the merge would be silently lost the next time the note was saved.
- **Workspaces.** Independent trees ("Work", "Side project", …) with their own folders and notes.
- **Inbox.** Every open browser tab that is not part of a workspace is listed at the bottom; drag it into the tree to file it, or drag a row out to send it back. Pages that belong to the browser or to this extension itself (`about:`, `chrome://`, extension pages) are never listed: a sidebar that lists itself is noise.
- **Opening a tab from the tree.** The toolbar's window button opens a browser tab exactly as the browser's own "+" would — whatever new-tab page you have configured — and files it under the selected row in one step, so it never lands in the Inbox first. Until the page reports a title the row is called "New tab"; after that it follows the tab like any other. The empty-state card offers the same action.
- **New tabs follow their opener.** A link opened from a structured tab lands under it by default. The workspace menu switches this to *next to it* or *leave unsorted*. A tab created before its URL resolved (`about:blank` while the page loads) is still filed correctly once the URL arrives.
- **The tab strip stays in order.** Dragging a node in the tree also reorders the matching browser tabs via `tabs.move`, so the strip above the panel agrees with the tree. Can be turned off from the same menu.
- **Search and quick filters.** The toolbar filter matches tab titles, custom titles, URLs, folder names, labels, short notes and the text inside notes, keeping matched branches visible. The filter row is hidden until you ask for it, with `/` as the shortcut.
- **Row properties.** A row expands into a card with status, start and due dates and a short note. Dates are typed and shown day first (`31.12.2026`) with a calendar popover beside the field, or typed directly; the database stores `YYYY-MM-DD`, which compares and matches Jira's `duedate`. The `labels` property still exists in the data — a labelled row survives its tab closing, and labels survive the Obsidian export — but there is no editor for it in the card, because the only labels in a Jira-shaped tree are Jira's.
- **Accent colours.** Click the stripe on the left edge of a row to pick one of eight fixed hues. A child row inherits its folder's colour and paints it softer; clearing the colour hands the row back to its parent.
- **Backup and exchange.** The workspace menu saves every workspace, node and note into one JSON file and restores it back; a single folder can be exported as an Obsidian-ready ZIP, and a folder of `.md` files can be imported as a new workspace. A restore replaces the current data, so it validates the file first and asks for confirmation.
- **Firefox containers.** A tab remembers the container it was opened in and returns there when it is reopened; a workspace can set a default container for tabs that never had one. The section is hidden on Chromium, which has no containers.
- **Multi-select.** Ctrl/Cmd-click toggles a row, Shift-click takes a run, and a batch bar closes, reopens, files or deletes the whole selection.
- **Two languages.** The interface ships in English and Russian, follows the browser's own language on first run, and can be switched from the workspace menu.

## Language

The interface is fully translated into English and Russian. On first run it follows the browser's UI language (`browser.i18n.getUILanguage()`, falling back to `navigator.language`): a `ru` prefix selects Russian, anything else English. The workspace menu offers *Auto*, *English* and *Русский*, and the choice is stored in `settings.language`.

Strings live in `src/lib/i18n.ts` as two compile-checked dictionaries keyed by a single `TranslationKey` union, so a key that exists in one language and not the other fails the build. Manifest strings — the extension description and the keyboard-shortcut label — use `_locales/{en,ru}/messages.json` with `default_locale: 'en'`. Dates are formatted day first regardless of language, because the stored `YYYY-MM-DD` is compared and shown as a calendar day rather than a locale-formatted instant.

## Layout

```text
┌─────────────────────────────┬──────────────────────────────────┐
│ sidebar (native)            │ page (regular browser tabs)      │
│ ┌─────────────────────────┐ │                                  │
│ │ workspace ▾  +  ⌕       │ │                                  │
│ ├─────────────────────────┤ │                                  │
│ │ ▾ 📁 Epic         2      │ │  the site you are reading        │
│ │   📄 Plan.md     1/3    │ │                                  │
│ │   🔒 GitHub PR           │ │                                  │
│ │   ○ Spec      (closed)  │ │                                  │
│ ├─────────────────────────┤ │                                  │
│ │ 📥 Unsorted (3)         │ │                                  │
│ └─────────────────────────┘ │                                  │
└─────────────────────────────┴──────────────────────────────────┘
```

## Development

Press `npm run dev` to work on the extension: Firefox loads it as a temporary add-on with auto-reload, and no signing is involved. Signing matters once only — when the build is installed for good.

To sign through the API, generate a key pair at <https://addons.mozilla.org/developers/addon/api/key/>, then export both values (never into the repository) and run `npm run sign:firefox`. `-- --dry-run` prints the add-on ID, version and source archive without submitting anything.

```bash
npm install
npm run dev              # Firefox with the sidebar loaded (auto-reload)
npm run dev -b chrome    # Chromium side panel
npm run check            # types + tests + both builds
```

`npm run build:firefox` and `npm run build:chrome` emit into `.output/<browser>-mv3/`; `npm run zip:*` produces store archives.

### Installing the built extension

- **Firefox:** `about:debugging` → *This Firefox* → *Load Temporary Add-on* → pick `.output/firefox-mv3/manifest.json`. The sidebar opens via *View → Sidebar → StructuredTabs*, the toolbar button, or `Alt+Shift+S`.
- **Chrome/Edge:** `chrome://extensions` → enable Developer mode → *Load unpacked* → select `.output/chrome-mv3`. Click the toolbar icon to open the side panel.

### Signing for personal use (unlisted)

Release Firefox refuses to install an unsigned add-on, so a build for everyday use has to be signed by AMO first. Signing **unlisted** keeps the add-on out of the store while still producing an installable `.xpi`.

```bash
export WEB_EXT_API_KEY=user:12345678:123     # https://addons.mozilla.org/developers/addon/api/key/
export WEB_EXT_API_SECRET=...
npm run sign:firefox                          # deploy → sign → .output/signed/structured-tabs-<version>.xpi
npm run sign:firefox -- --dry-run             # print ID, version and source archive, submit nothing
```

Updates install over the previous version like any `.xpi`, and the tree survives because the add-on ID — which is what the data is filed under — does not change. Two rules make this work, and the script enforces both:

- **The ID never changes.** A different ID is a different add-on, so the stored tree would simply not be there.
- **The version must increase.** Firefox treats an equal or lower version as already installed and silently declines, which reads like a broken file. The script rebuilds first, then reads the ID and version back out of the signed `.xpi` and fails if either disagrees.

The signed `.xpi` comes from AMO, not from the browser: `web-ext sign` uploads the archive, AMO signs it server-side, and the script downloads the finished file into `.output/signed/`. Developer Edition is not part of this path.

Note that `--approval-timeout=0` does not speed signing up — in that mode web-ext skips the download and returns without a file, so waiting *is* the step that fetches the `.xpi`. A version sent to manual review exceeds the wait and has to be downloaded from the AMO version page; re-running the script would resubmit a version that already exists.

An unlisted build cannot update itself, and `update_url` is not an option: AMO rejects any manifest that declares one (`web-ext lint` reports `MANIFEST_UPDATE_URL`, "not allowed for Mozilla-hosted add-ons"), and without it Firefox only looks for updates among *listed* versions. A new version is therefore installed by downloading the `.xpi` from the release page and opening it — Firefox replaces the code and keeps the stored tree, because the add-on ID, which the data is filed under, does not change.

### Rows imported from a backup

A backup stores workspaces, rows and notes, but not the `bindings` table: browser tab ids mean nothing after a restart or on another machine. So restored rows come back marked closed, which is honest — nothing is bound to them yet.

If the pages they name happen to be open already (importing a backup from another profile, say), pressing a row focuses that existing tab instead of opening a second one, and the row turns live. Rows are matched by exact address, and only when that address belongs to exactly one row; two rows sharing an address are paired by tab position instead.

### Releases

Pushing a `v*` tag runs `.github/workflows/release.yml`, which builds both browsers, signs the Firefox build through AMO and publishes a release. The signing keys are repository secrets: `WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET`, from <https://addons.mozilla.org/developers/addon/api/key/>.

Asset names carry no version, because GitHub already puts the tag in the path. That makes these permanent links to the newest build:

```text
https://github.com/LynxPDA/StructuredTabs/releases/latest/download/structuredtabs-firefox.xpi
https://github.com/LynxPDA/StructuredTabs/releases/latest/download/structuredtabs-chrome.zip
https://github.com/LynxPDA/StructuredTabs/releases/latest/download/structuredtabs-sources.zip
```

Every earlier release keeps its own files, so nothing is lost, and the version stays readable inside each archive's `manifest.json`.

### Visual and end-to-end checks

```bash
npm run build:chrome
npm run screens            # → docs/screens/*.png
npm run e2e                # real Chrome: all seven e2e suites below
npm run e2e:tabs           # new-tab placement modes
npm run e2e:inbox          # dragging a row back to the Inbox
npm run e2e:notes          # note page, checkbox writes to IndexedDB
npm run e2e:select         # multi-select, batch bar, filter chips
npm run e2e:props          # properties card writes status, dates, labels, note
npm run e2e:jira           # Jira dialog against a local stub server
npm run e2e:lifecycle      # pinned vs unpinned closing, reopening a grey row
```

`screens` loads the built extension into headless Chrome, seeds a demo tree (two folders, nested tabs, a note with checkboxes) and captures the panel in its main states. Headless Chrome cannot dock a `side_panel`, so the panel document is opened as a normal tab at sidebar size — same React tree, same Dexie data, same CSS. The `e2e:*` scripts are real-browser counterparts of the unit tests: `e2e:tabs` opens a link from a bound tab and asserts where the new node lands, `e2e:inbox` drags a row out and checks the tab comes back to the list, `e2e:notes` opens a note page and toggles a checkbox against IndexedDB, `e2e:select` exercises multi-select, the batch bar and the filter chips, `e2e:props` drives the properties card and asserts each field reaches IndexedDB, `e2e:jira` runs a local HTTP server that imitates `/rest/api/2/myself` and `/search`, and `e2e:lifecycle` follows a pinned row through closing, greying out and reopening, then does the same for an unpinned one that must disappear.

Two details are worth knowing before adding a check. Opacity is animated, so a visibility assertion has to wait for the transition to settle or run with transitions disabled; a mid-animation read proves nothing. And a synthetic `DragEvent` never reaches Pragmatic DnD, which tracks the pointer itself, so drag tests replay the gesture with `page.mouse`.

Screenshots live in `docs/screens/`:

| File            | Shows                                             |
| --------------- | ------------------------------------------------- |
| `01-empty.png`  | first run, empty workspace                        |
| `02-tree.png`   | folders, a pinned tab, `2/4` task badges          |
| `03-editor.png` | note opened as a page on the right, split mode    |
| `04-menu.png`   | workspace menu with the new tab-placement options |

## Architecture

```text
src/
  entrypoints/
    background.ts        tab events → IndexedDB (single source of truth)
    sidepanel/           the structure tree UI
    editor/              full-page markdown editor (/editor.html?docId=…)
  lib/
    types.ts             Workspace / TreeNode / DocRecord / Settings
    db.ts                Dexie schema, fractional ordering, settings
    actions.ts           tree mutations + tab lifecycle (open/close/adopt)
    tab-sync.ts          browser ↔ tree reconciliation, restart recovery
    browser-api.ts       typed access to Firefox/Chromium-only APIs
    i18n.ts              en/ru dictionaries, language detection, `t()`
    dates.ts             ISO storage ↔ day-first display and parsing
    colors.ts            accent palette and inheritance
    useData.ts           live Dexie queries
    useLiveTabs.ts       live tab list for the Inbox
  components/            TreePanel, TreeRow, InboxPanel, EditorPage…
tests/                   vitest suites over the real (fake) IndexedDB layer
```

Design decisions worth knowing before changing things:

1. **The sidebar is the native one.** Extensions cannot resize the native sidebar programmatically, so the panel is responsive inside whatever width the user drags it to. No content-script overlay is used: that would break on `X-Frame-Options`/CSP pages and on internal browser pages.
2. **Ordering uses fractional indexes.** `order` is a base62 key from `fractional-indexing`; a drag rewrites one row instead of renumbering siblings. Keys must be compared by code unit (`compareOrder`), never with `localeCompare` — locale collation interleaves `A`/`a` and corrupts the tree.
3. **Tab identity is not `tabId`.** After a restart every tab gets a new id. Firefox restores the mapping from `sessions.setTabValue`; Chromium falls back to matching open tabs by normalised URL. Unmatched active nodes become closed rows — nothing is dropped.
4. **`tabState` is the source of truth for what is open.** `saved` means "no browser tab"; `active`/`discarded` mean a live tab is bound. `bindings` is the bridge table and can always be rebuilt from a reconcile pass.
5. **Notes are separate rows.** `docs.content` holds the markdown text so the tree query never loads note bodies; task counters are denormalised onto the node to render `3/5` badges without parsing.
6. **The tree owns the order, the strip follows.** `syncBrowserTabOrder()` flattens the tree depth-first and calls `tabs.move` per bound tab. It is best-effort on purpose: a tab closed mid-walk is skipped, because a stale strip is better than a thrown error. `newTabPlacement` is read from settings on every `onCreated`, so the mode switch needs no restart.
7. **`onCreated` may not know the URL.** Firefox and Chromium can report a tab as `about:blank` and deliver the real URL in a later `onUpdated`. The opener id is parked in a `pendingCreate` map and the node is built when the URL arrives; without that, such tabs silently landed in the Inbox.
8. **Dates are stored as days, not instants.** `YYYY-MM-DD` compares lexicographically, matches Jira's `duedate` and survives time zones. The interface writes the day first (`12.09.2026`, `12.09` on a row badge) and parses typed input itself rather than using `<input type="date">`, whose rendering follows the engine locale instead of the extension's language.
9. **Strings go through `t()`.** Both dictionaries are typed by one `TranslationKey` union, so adding a key to one language and forgetting the other is a compile error rather than a blank label at runtime. Nothing user-visible is hard-coded in a component.

## Roadmap

Three iterations of `todo.md` are implemented. The first added URL locking with folder wake-up, inherited accent colours, expandable tab property cards with dates/labels/notes, and Jira Server / Data Center JQL folders. The second reworked what happens to a tab when it closes and made notes pleasant to write:

- **A pinned row is a bookmark.** One lock glyph on the row shows the state and toggles it; pinned rows keep it visible and closing their tab leaves the row in the tree, greyed out and reopenable with a click. Closing an unpinned row drops it and lifts its children, so the tree only shows what is really there.
- **Deleting from the structure closes the tab.** Bindings go first, which is what keeps the removal from racing `tabs.onRemoved`.
- **Confirmations live in the panel.** Firefox remembers "never ask again" for a native dialog forever, so one tick used to break every deletion. Escape, Enter and a red button for dangerous actions came along with the fix.
- **Notes open in a visual editor.** TipTap runs entirely offline and serialises back to plain markdown, so the database still stores `.md`. The editor is its own entrypoint: the panel stays at 90 kB.
- **The filter row is hidden until asked for**, and the note preview is left-aligned instead of floating in the middle of the window.

The third iteration is about removing what the panel does not need and translating the rest:

- **English and Russian.** The interface follows the browser's language on first run and switches from the workspace menu; both dictionaries are compile-checked.
- **Fewer duplicate controls.** A tab row no longer carries a "back to unsorted" button when dragging the row does the same thing, the status dot that looked like a broken checkbox is gone, and the accent palette moved onto the stripe it paints instead of being a separate button.
- **Day-first dates.** Input and display are `31.12.2026`; storage is unchanged.
- **One switch for a repeated question.** Deleting still asks by default, and the workspace menu can turn that off for people who delete often.
- **An audit pass.** Closing a nested branch now walks children before parents, the first-run seed goes through `ensureInitialData()` instead of racing it, and the unused `sleepNode`, `promoteInlineNoteToDoc` and two dead icons were removed.

Jira folders mirror a JQL query into the tree. A sync matches issues by key, so refreshing updates rows instead of duplicating them, and local edits win: a custom title, a note or a manually set `Blocked` survive a refresh. Issues that drop out of the query are marked stale, never deleted, because a node may carry the user's own notes. Connections live in their own table and are excluded from backups, so tokens never leave the machine. Host access is optional (`optional_host_permissions`) and requested when a connection is saved.

## Testing

```bash
npm test        # vitest
npm run compile # tsc --noEmit
npm run check   # all of the above + both builds
```

The suites run against a real IndexedDB implementation (`fake-indexeddb`) and an in-memory browser shim, so they cover the parts that are easy to break: tab lifecycle, restart reconciliation and binding invariants. `web-ext lint` reports zero errors for the Firefox build (the remaining warnings come from vendored React/micromark code).

## Privacy

Everything stays in local IndexedDB — one database named `structuredtabs`, holding workspaces, nodes, note bodies, tab bindings, settings and the five automatic snapshots. There are no network requests, no analytics and no remote code; the extension only asks for `tabs`, `storage`, `unlimitedStorage`, `sessions` (Firefox) and `sidePanel` (Chromium).

That has one consequence worth stating plainly: **uninstalling the extension deletes the data.** The database lives inside the browser profile under the extension's own origin, and the browser removes it with the add-on. Updating the extension keeps everything, and the automatic snapshots cover a mistaken deletion, but nothing survives an uninstall and there is no sync. Export a workspace to ZIP, or take a full backup, if the structure is work you would miss. A future iteration may sync, but data of this shape (Markdown notes, a tree, pinned addresses) does not fit `storage.sync`, whose whole quota is 100 KB.
