# StructuredTabs

A tab manager that lives in the browser's own sidebar and organises tabs as a tree, the way Jira Structure organises issues.

Firefox 140+ is the primary target; Chrome and Edge 138+ work from the same source.

## Why

A tab strip is a queue: it shows the order you opened things in, not how they relate. Ten tabs into a research task, the strip is a wall of titles and the browser's own tab groups are one flat level deep.

StructuredTabs keeps a tree instead. A folder can hold folders, tabs and notes to any depth, and a tab you close can stay in the tree as a bookmark so the shape of the work survives the session.

## What you get

**A tree in the native sidebar.** Folders nest to any depth, hold tabs and Markdown notes side by side, and drag by the row — dropping in the middle third of a row nests, the outer thirds reorder. The panel docks next to the page you are reading, so the tree and the site share the screen.

**Two kinds of tab row.** Pinned rows are bookmarks: closing the browser tab leaves the row in the tree, greyed out, reopening the last address it was on. Unpinned rows are just live tabs — closing one drops the row and lifts its children. One lock glyph per row both shows and toggles the state.

**Notes that are plain Markdown.** Any folder can hold notes. A note opens as its own page beside the site you are reading, in Visual, Markdown or Split mode, with clickable checkboxes and autosave. The page stays open when you switch to another tab, so you can return to it without reopening, and it opens at the top of the note. In the visual editor a plain click puts the caret in a link's text so you can edit it, Ctrl/Cmd-click opens the link in a new tab, and links in the split preview open in a new tab without navigating the editor away. Tables are asked for by size: a grid picks the small ones, two fields cover anything larger, and afterwards the same button — or a right click inside the table — adds and removes rows and columns, toggles the header and deletes the table.

**Rows carry properties.** Status, start and due dates, a short note and an accent colour, in a card that expands from the row. Dates are typed and shown day first (`31.12.2026`) and stored as `YYYY-MM-DD`, so they compare as dates rather than as text. An accent stripe sits in its own fixed slot, so a coloured row and its plain neighbours keep the same title alignment.

**The current tab is one click away.** The toolbar's locate button opens the workspace and path of the tab you are looking at, collapses every other folder in that workspace, clears search and filters, unfolds a folded Jira block and focuses the row. An unbound tab opens Unsorted, selects its row there and focuses it; browser and extension pages have nothing to show, so the button is disabled for them. Nothing moves by itself when you switch tabs.

**Jira folders.** A folder can mirror a JQL query. Its own rows — notes, subfolders, filed tabs — stay on top, and the issues the query returns live below a `Jira · N` separator that folds them shut in one click. The list is the query's: it follows the `ORDER BY`, and an issue that drops out of the result leaves the folder. A custom title, a note and a colour are never overwritten by a refresh.

**Jira owns the status, you own the dates.** A synced issue's status is the board's, so the row shows it instead of offering to change it: the dot takes the colour Jira gives the status, and the card names the exact column — a workflow may have 260 of them, so naming the real one beats forcing it into four buckets. Nothing is inferred from the status name: a column called "On Hold" keeps the colour your board gives it, because on one board it means parked and on another it means stopped, and a row that disagrees with the board it mirrors is worse than a row that says less. Dates are the opposite: Jira Server has no universal start or end field, and guessing by name locks a field with the wrong date on some installations, so `Start` and `Due` are always yours to type and a refresh never touches them. Two ways to authenticate, the browser session and a personal access token; there is no user-and-password mode, so no password is stored.

**Unsorted tabs are always in sight.** Every open tab that is not filed yet is listed at the bottom of the panel, in a strip that folds to one line: drag one into the tree to file it, drag a row out to send it back. Clicking a row switches to that tab — the setting behind the gear turns that off when filing a batch, so a click only selects. Ctrl/Cmd-click or Shift-click takes several at once, and dragging any of them files the whole batch in the order shown. A folder goes with its contents — its tabs return to Unsorted and its notes go with it. Browser and extension pages are never listed — a sidebar that lists itself is noise. A right click on a tab row, in the tree or in Unsorted, offers **Copy link**: it copies the address without changing the selection, and folders and notes keep the browser's own menu.

**New tabs land where you expect.** The toolbar opens a browser tab exactly as the browser's own "+" would, and files it under the selected row in one step, so it never appears in the unsorted list first. The same rule places a new folder or note: inside a selected folder, beside a selected tab or note, and at the root when nothing is selected — clicking the empty area below the rows clears the selection. Links opened from a structured tab follow their opener; the settings menu switches that to "next to it" or "leave unsorted".

**Workspaces.** Independent trees — "Work", "Side project" — each with its own folders and notes.

**Search and quick filters.** The filter matches titles, custom titles, addresses, folder names, labels, short notes and note bodies, keeping matched branches visible. The filter row adds an **Overdue** chip and a compact colour button whose popover picks one of eight accent colours; colour filtering uses the colour a row actually shows, including one inherited from its folder, and all active filters combine. Hidden until you ask for it, with `/` as the shortcut; `Reset` clears both the chips and the colour, while clearing the search field leaves them alone.

**Multi-select.** Ctrl/Cmd-click toggles a row, Shift-click takes a run, and a batch bar closes, reopens, files or deletes the whole selection.

**Backup and exchange.** One JSON file holds every workspace, row and note. A folder exports as an Obsidian-ready ZIP, and a folder of `.md` files imports as a new workspace. A restore validates the file first and asks before replacing anything.

**English and Russian.** Follows the browser's language on first run and switches from the settings menu.

## Screens

Click any screenshot to open it full size.

| | | |
| --- | --- | --- |
| [![The tree in the sidebar](docs/img/02-tree.png)](docs/img/02-tree.png)<br>The tree | [![An empty first run](docs/img/01-empty.png)](docs/img/01-empty.png)<br>First run | [![A note beside the page](docs/img/03-editor.png)](docs/img/03-editor.png)<br>A note |
| [![The properties card with its date picker](docs/img/08-calendar.png)](docs/img/08-calendar.png)<br>Properties | [![Asking for a table by size](docs/img/10-table-picker.png)](docs/img/10-table-picker.png)<br>Tables | [![The workspace menu](docs/img/04-menu.png)](docs/img/04-menu.png)<br>Workspaces |
| [![The settings menu](docs/img/05-settings.png)](docs/img/05-settings.png)<br>Settings | [![Row actions on hover](docs/img/06-row-actions.png)](docs/img/06-row-actions.png)<br>Row actions | [![The note toolbar at panel width](docs/img/09-toolbar.png)](docs/img/09-toolbar.png)<br>Toolbar |

## Install

The extension is self-signed through AMO as an unlisted add-on, so it installs without a store listing.

Download the newest build and open the file:

| Browser | File |
| --- | --- |
| Firefox 140+ | [`structuredtabs-firefox.xpi`](https://github.com/LynxPDA/StructuredTabs/releases/latest/download/structuredtabs-firefox.xpi) |
| Chrome / Edge 138+ | [`structuredtabs-chrome.zip`](https://github.com/LynxPDA/StructuredTabs/releases/latest/download/structuredtabs-chrome.zip) |

- **Firefox:** open the `.xpi` and confirm. The sidebar appears after install; reopen it later from *View → Sidebar → StructuredTabs*, the toolbar button, or `Alt+Shift+S`.
- **Chrome / Edge:** unpack the ZIP, then `chrome://extensions` → enable *Developer mode* → *Load unpacked* and pick the unpacked folder. Click the toolbar icon to open the side panel.

To upgrade, download the new `.xpi` and open it: the code is replaced and the tree is kept. Updates cannot be automatic — AMO forbids `update_url` in a manifest it signs, and an unlisted add-on has no listed versions to update from.

## How it behaves

These are the rules the extension follows, and the ones people ask about first.

- **A pin keeps the row, not the page.** The title and address of a tab row always follow the live tab, pinned or not. A row filed on an error page fixes itself once the page loads; a chat tab pinned on one channel follows you into the next one. Only a title you typed yourself outranks the tab.
- **Deleting from the tree closes the tab.** It is one action, not two.
- **A restored backup comes back closed.** A backup holds workspaces, rows and notes but no browser tab ids, which mean nothing after a restart or on another machine. If the pages a restored row names happen to be open already, pressing the row focuses that tab instead of opening a second one.
- **The browser's tab strip is not reordered.** The panel is the source of truth for the tree, the strip for tabs; dragging a row does not move tabs around above you.
- **A link opened on a page becomes a child of that page; a link launched by another program does not.** The browser tells the two apart through one event (`webNavigation.onCreatedNavigationTarget`), not through `openerTabId` — Chrome sets the opener on external launches too, which is why the same link used to land differently depending on whether it came from a chat client or a terminal.
- **Data never leaves the machine.** No network requests, no analytics, no remote code. Jira is the one exception, and only for the server you configure yourself.

## Your data

Everything lives in local IndexedDB, in one database named `structuredtabs`: workspaces, rows, note bodies, tab bindings and settings.

**Uninstalling the extension deletes it.** The database lives inside your browser profile under the extension's own origin, and the browser removes it with the add-on. Upgrading keeps everything, but nothing survives an uninstall and there is no sync. Export a workspace to ZIP or take a full backup if the structure is work you would miss.

## Development

```bash
npm install
npm run dev          # Firefox with the sidebar loaded, auto-reload
npm run dev -b chrome
npm run check        # types, tests, both builds
npm run deploy       # what a user installs: tests, both builds, both archives
```

Building, signing and releasing are described in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md#build-and-release); the rules an agent must follow when changing the code are in [`AGENTS.md`](AGENTS.md).

## More

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — how it is built and why: data model, tab lifecycle, notes, exchange formats, testing.
- [`AGENTS.md`](AGENTS.md) — the working agreement: commands, layer rules, forbidden shortcuts, traps already hit.
- [`todo.md`](todo.md) — the current plan and what came out of it.

Licensed under Apache-2.0. Code and issues: <https://github.com/LynxPDA/StructuredTabs>.
