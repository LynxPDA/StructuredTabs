# StructuredTabs

Код и документация: <https://github.com/LynxPDA/StructuredTabs>. Лицензия — Apache-2.0.

Jira Structure-style tab manager for Firefox (primary) and Chromium browsers.
Folders, floated bookmarks and Markdown notes live in the native browser
sidebar, next to the page you are working on.

![layout](docs/layout.txt)

## What it does

- **Structure tree in the sidebar.** Folders nest to any depth and hold tabs and
  Markdown notes side by side. Drag rows to reorder or re-parent them; dropping
  in the middle third of a row nests, the outer thirds reorder.
- **Two kinds of tab rows.** A pinned row (`lockUrl`) is a bookmark: closing its
  browser tab leaves the row in the tree, greyed out and reopenable with a
  click. An unpinned row is just a live tab, so closing it drops the row and
  lifts its children. One lock glyph on the row shows and toggles the state.
  Deleting from the structure always closes the browser tab.
- **Markdown notes.** Any folder can hold `.md` files. A note opens as its own
  page on the right, next to the site you are reading: Edit / Split / Preview,
  clickable `- [ ]` checkboxes, autosave, live sync with the tree. Clicking the
  same note again focuses its page instead of opening a second copy.
- **Workspaces.** Independent trees ("Work", "Pet project", …) with their own
  folders and notes.
- **Inbox.** Every open browser tab that is not part of a workspace is listed at
  the bottom; drag it into the tree to file it. Pages that belong to the browser
  or to this extension itself (`about:`, `chrome://`, extension pages) are never
  listed: a sidebar that lists itself is noise.
- **New tabs follow their opener.** A link opened from a structured tab lands
  under it by default. Settings → *Новые вкладки из вкладки* switch this to
  *next to it* or *leave in the Inbox*. A tab created before its URL resolved
  (`about:blank` while the page loads) is still filed correctly once the URL
  arrives.
- **Tab strip stays in order.** Dragging a node in the tree also reorders the
  matching browser tabs via `tabs.move`, so the strip above the panel agrees
  with the tree. Can be turned off from the same menu.
- **Search.** The toolbar filter matches tab titles, custom titles, URLs, folder
  names and the text inside notes, keeping matched branches visible.
- **Backup and exchange.** The workspace menu saves every workspace, node and
  note into one JSON file and restores it back; a single folder can be exported
  as an Obsidian-ready ZIP, and a folder of `.md` files can be imported as a new
  workspace. A restore replaces the current data, so it validates the file first
  and asks for confirmation.
- **Firefox containers.** A tab remembers the container it was opened in and
  returns there when it is reopened; a workspace can set a default container for
  tabs that never had one. The section is hidden on Chromium, which has no containers.
- **Multi-select.** Ctrl/Cmd-click toggles a row, Shift-click takes a run, and a
  batch bar closes, reopens, files or deletes the whole selection.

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
│ │ 📥 Не распределены (3)  │ │                                  │
│ └─────────────────────────┘ │                                  │
└─────────────────────────────┴──────────────────────────────────┘
```

## Development

```bash
npm install
npm run dev              # Firefox with the sidebar loaded (auto-reload)
npm run dev -b chrome    # Chromium side panel
npm run check            # types + tests + both builds
```

`npm run build:firefox` and `npm run build:chrome` emit into
`.output/<browser>-mv3/`; `npm run zip:*` produces store archives.

### Installing the built extension

- **Firefox:** `about:debugging` → *This Firefox* → *Load Temporary Add-on* →
  pick `.output/firefox-mv3/manifest.json`. The sidebar opens via
  *View → Sidebar → StructuredTabs*, the toolbar button, or `Alt+Shift+S`.
- **Chrome/Edge:** `chrome://extensions` → enable Developer mode → *Load
  unpacked* → select `.output/chrome-mv3`. Click the toolbar icon to open the
  side panel.

### Visual and end-to-end checks

```bash
npm run build:chrome
npm run screens            # → docs/screens/*.png
npm run e2e                # real Chrome: all seven e2e suites below
npm run e2e:tabs           # new-tab placement modes
npm run e2e:inbox          # node back to the Inbox
npm run e2e:notes          # note page, checkbox writes to IndexedDB
npm run e2e:select         # multi-select, batch bar, filter chips
npm run e2e:props          # properties card writes status, dates, labels, note
npm run e2e:jira           # Jira dialog against a local stub server
npm run e2e:lifecycle      # pinned vs unpinned closing, reopening a grey row
```

`screens` loads the built extension into headless Chrome, seeds a demo tree
(two folders, nested tabs, a note with checkboxes) and captures the panel in
its main states. Headless Chrome cannot dock a `side_panel`, so the panel
document is opened as a normal tab at sidebar size — same React tree, same Dexie
data, same CSS. The `e2e:*` scripts are real-browser counterparts of the unit
tests: `e2e:tabs` opens a link from a bound tab and asserts where the new node
lands, `e2e:inbox` returns a node to the Inbox and checks the tab comes back,
`e2e:notes` opens a note page and toggles a checkbox against IndexedDB,
`e2e:select` exercises multi-select, the batch bar and the filter chips,
`e2e:props` drives the properties card and asserts each field reaches
IndexedDB, `e2e:jira` runs a local HTTP server that imitates
`/rest/api/2/myself` and `/search`, and `e2e:lifecycle` follows a pinned row
through closing, greying out and reopening, then does the same for an unpinned
one that must disappear.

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
    useData.ts           live Dexie queries
    useLiveTabs.ts       live tab list for Inbox
  components/            TreePanel, TreeRow, InboxPanel, EditorPage…
tests/                   vitest suites over the real (fake) IndexedDB layer
```

Design decisions worth knowing before changing things:

1. **The sidebar is the native one.** Extensions cannot resize the native
   sidebar programmatically, so the panel is responsive inside whatever width
   the user drags it to. No content-script overlay is used: that would break on
   `X-Frame-Options`/CSP pages and on internal browser pages.
2. **Ordering uses fractional indexes.** `order` is a base62 key from
   `fractional-indexing`; a drag rewrites one row instead of renumbering
   siblings. Keys must be compared by code unit (`compareOrder`), never with
   `localeCompare` — locale collation interleaves `A`/`a` and corrupts the tree.
3. **Tab identity is not `tabId`.** After a restart every tab gets a new id.
   Firefox restores the mapping from `sessions.setTabValue`; Chromium falls back
   to matching open tabs by normalised URL. Unmatched active nodes become
   closed rows — nothing is dropped.
4. **`tabState` is the source of truth for what is open.** `saved` means "no browser
   tab"; `active`/`discarded` mean a live tab is bound. `bindings` is the bridge
   table and can always be rebuilt from a reconcile pass.
5. **Notes are separate rows.** `docs.content` holds the markdown text so the
   tree query never loads note bodies; task counters are denormalised onto the
   node to render `3/5` badges without parsing.
6. **The tree owns the order, the strip follows.** `syncBrowserTabOrder()`
   flattens the tree depth-first and calls `tabs.move` per bound tab. It is
   best-effort on purpose: a tab closed mid-walk is skipped, because a stale
   strip is better than a thrown error. `newTabPlacement` is read from settings
   on every `onCreated`, so the mode switch needs no restart.
7. **`onCreated` may not know the URL.** Firefox and Chromium can report a tab
   as `about:blank` and deliver the real URL in a later `onUpdated`. The opener
   id is parked in a `pendingCreate` map and the node is built when the URL
   arrives; without that, such tabs silently landed in the Inbox.

## Roadmap

Two iterations of `todo.md` are implemented. The first added URL locking with
folder wake-up, inherited accent colours, expandable tab property cards with
dates/labels/notes, and Jira Server / Data Center JQL folders. The second
reworked what happens to a tab when it closes and made notes pleasant to write:

- **A pinned row is a bookmark.** One lock glyph on the row shows the state and
  toggles it; pinned rows keep it visible and closing their tab leaves the row
  in the tree, greyed out and reopenable with a click. Closing an unpinned row drops it and
  lifts its children, so the tree only shows what is really there.
- **Deleting from the structure closes the tab.** Bindings go first, which is
  what keeps the removal from racing `tabs.onRemoved`.
- **Confirmations live in the panel.** Firefox remembers "never ask again" for a
  native dialog forever, so one tick used to break every deletion. Escape,
  Enter and a red button for dangerous actions came along with the fix.
- **Notes open in a visual editor.** TipTap runs entirely offline and serialises
  back to plain markdown, so the database still stores `.md`. The editor is its
  own entrypoint: the panel stays at 90 kB.
- **The filter row is hidden until asked for**, and the note preview is
  left-aligned instead of floating in the middle of the window.


Jira folders mirror a JQL query into the tree. A sync matches issues by key, so
refreshing updates rows instead of duplicating them, and local edits win: a
custom title, a note or a manually set `Blocked` survive a refresh. Issues that
drop out of the query are marked stale, never deleted, because a node may carry
the user's own notes. Connections live in their own table and are excluded from
backups, so tokens never leave the machine. Host access is optional
(`optional_host_permissions`) and requested when a connection is saved.

## Testing

```bash
npm test        # vitest
npm run compile # tsc --noEmit
npm run check   # all of the above + both builds
```

The suites run against a real IndexedDB implementation (`fake-indexeddb`) and an
in-memory browser shim, so they cover the parts that are easy to break: tab
lifecycle, restart reconciliation and binding invariants. `web-ext lint` reports
zero errors for the Firefox build (the remaining warnings come from vendored
React/micromark code).

## Privacy

Everything stays in local IndexedDB. There are no network requests, no analytics
and no remote code; the extension only asks for `tabs`, `storage`,
`unlimitedStorage`, `sessions` (Firefox) and `sidePanel` (Chromium).
