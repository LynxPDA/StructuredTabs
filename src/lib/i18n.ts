/**
 * Interface language.
 *
 * English and Russian are first-class: the extension is published to both
 * audiences, and the user may simply prefer one over the browser's own locale.
 * Anything that is not Russian falls back to English, so an untranslated locale
 * still gets a complete interface rather than a half-empty one.
 *
 * Strings that end up in the database (the default workspace name, a new
 * folder's title) are translated at creation time: rewriting stored titles when
 * the language changes would rename the user's own work.
 */
import { useSyncExternalStore } from 'react';
import type { LanguageSetting } from './types';

export type Language = 'en' | 'ru';

const en = {
  'common.cancel': 'Cancel',
  'common.close': 'Close',
  'common.delete': 'Delete',
  'common.save': 'Save',
  'common.ok': 'OK',
  'common.confirm': 'Confirm',
  'common.clear': 'Clear',
  'common.reset': 'Reset',
  'common.untitled': 'Untitled',
  'common.expand': 'Expand',
  'common.collapse': 'Collapse',

  'accent.slate': 'Grey',
  'accent.red': 'Red',
  'accent.orange': 'Orange',
  'accent.amber': 'Yellow',
  'accent.green': 'Green',
  'accent.teal': 'Teal',
  'accent.blue': 'Blue',
  'accent.purple': 'Purple',

  'status.todo': 'To Do',
  'status.in_progress': 'In Progress',
  'status.blocked': 'Blocked',
  'status.done': 'Done',

  'filter.active': 'Open',
  'filter.closed': 'Closed',
  'filter.docs': 'Notes',
  'filter.group.tabs': 'Tabs',
  'filter.group.type': 'Type',
  'filter.group.status': 'Status',

  'workspace.defaultName': 'Work',
  'workspace.switch': 'Switch workspace',
  'workspace.none': 'No workspace',
  'workspace.menu': 'Workspaces',
  'workspace.new': 'New workspace',
  'workspace.rename': 'Rename',
  'workspace.closeTabs': 'Close all tabs',
  'workspace.placement': 'New tabs from a tab',
  'workspace.placement.child': 'Inside the opener',
  'workspace.placement.sibling': 'Next to the opener',
  'workspace.placement.inbox': 'Leave unsorted',
  'workspace.container': 'Workspace container',
  'workspace.noContainer': 'No container',
  'workspace.data': 'Workspace data',
  'workspace.exportZip': 'Export this workspace to ZIP',
  'workspace.importZip': 'Import from ZIP (adds a workspace)',
  'workspace.exportBackup': 'Save a copy to a file',
  'workspace.importBackup': 'Restore from a copy',
  'workspace.importFolder': 'Import a folder of .md',
  'workspace.jira': 'Connect to Jira',
  'workspace.delete': 'Delete workspace',
  'workspace.confirmDelete': 'Confirm before deleting',
  'workspace.createTitle': 'New workspace',
  'workspace.createMessage': 'The name appears in the switcher at the top left.',
  'workspace.createValue': 'New workspace',
  'workspace.createConfirm': 'Create',
  'workspace.cannotDeleteLast': 'The last workspace cannot be deleted.',
  'workspace.deleteTitle': 'Delete workspace',
  'workspace.deleteMessage': 'Delete “{name}” with all its folders and notes?',
  'workspace.restoreTitle': 'Restore from a copy',
  'workspace.restoreMessage':
    'Replace every workspace with the contents of the copy? Now: {workspaces} workspaces, {nodes} rows.',
  'workspace.restoreConfirm': 'Replace',
  'workspace.restored':
    'Restored: {workspaces} workspaces, {nodes} rows, {docs} notes.',
  'workspace.readFailed': 'The file could not be read.',
  'workspace.importEmpty': 'No .md files were found in that folder.',
  'workspace.importFallbackName': 'Import',
  'workspace.imported': 'Imported: {docs} notes, {nodes} rows.',
  'workspace.importFailed': 'The folder could not be imported.',
  'workspace.zipFailed': 'The archive could not be built.',
  'workspace.importNoManifest': 'This archive does not contain a StructuredTabs workspace.',
  'workspace.importNewer': 'This archive was created by a newer version of StructuredTabs.',

  'settings.title': 'Settings',
  'settings.placement': 'New tabs from a tab',
  'settings.placement.child': 'Inside the opener',
  'settings.placement.sibling': 'Next to the opener',
  'settings.placement.inbox': 'Leave unsorted',
  'settings.container': 'Workspace container',
  'settings.noContainer': 'No container',
  'settings.autoBind': 'Adopt reopened bookmarks',
  'settings.confirmDelete': 'Confirm before deleting',
  'settings.language': 'Language',
  'settings.backup': 'Database backup',
  'settings.exportBackup': 'Save a full copy (.zip)',
  'settings.importBackup': 'Restore from a copy',
  'settings.snapshots': 'Automatic snapshots',
  'settings.snapshotHint': 'Replace the database with this snapshot',
  'settings.snapshot.window_close': 'Before a window closed',
  'settings.snapshot.before_restore': 'Before a restore',
  'settings.snapshot.manual': 'Manual snapshot',
  'settings.snapshotNow': 'Take a snapshot now',
  'settings.snapshotSaved': 'Snapshot saved.',
  'settings.restoreSnapshotTitle': 'Restore a snapshot',
  'settings.restoreSnapshotMessage':
    'Replace the whole database with this snapshot? The current state is saved first.',

  'toolbar.pinActiveTab': 'Pin the current tab here',
  'toolbar.newFolder': 'New folder',
  'toolbar.newDoc': 'New note',
  'toolbar.newTab': 'Open a new tab here',
  'toolbar.collapseAll': 'Collapse all',
  'toolbar.filter': 'Filter and search',
  'toolbar.inbox': 'Show unsorted tabs',
  'toolbar.searchPlaceholder': 'Filter by title, link and note text',

  'tree.aria': 'Tab structure',
  'tree.nothingFound': 'Nothing found',
  'tree.empty': 'Empty. Create a folder or drag a tab up from the list below.',
  'tree.dropHere': 'Drag a tab here',
  'tree.alreadyFiled': 'That tab is already in the structure.',
  'tree.emptyTab': 'A new tab',
  'tree.emptyFolder': 'New folder',
  'tree.emptyNote': 'New note',
  'tree.rootDrop': 'Drop here to move to the top level',
  'tree.lock.locked': 'The address is pinned — click to unpin',
  'tree.lock.unlocked': 'Pin the address (bookmark mode)',
  'tree.closeSubtree': 'Close every open tab of this folder',
  'tree.openSubtree': 'Open every sleeping tab of this folder',
  'tree.accent': 'Accent colour',
  'tree.setStatus': 'Status: click to change',
  'tree.paletteClear': 'Clear (inherit from the folder)',
  'tree.jiraRefresh': 'Refresh from Jira',
  'tree.jiraConfigure': 'Attach a Jira JQL query',
  'tree.jiraSettings': 'Jira query settings',
  'tree.jiraSyncing': 'Refreshing…',
  'tree.jiraBlock': 'Jira · {count}',
  'tree.jiraBlockToggle': 'Fold or unfold the list the query brings in',
  'tree.jiraSummary': 'Jira: {total} issues, {created} new, {updated} updated',
  'tree.jiraSummarySame': 'Jira: {total} issues, nothing changed',
  'tree.jiraAll': 'Refresh every Jira folder',
  'tree.jiraAllSummary': 'Jira folders refreshed: {folders}, new issues: {created}',
  'tree.jiraAllNone': 'There are no Jira folders in this workspace',
  'tree.exportZip': 'Export to ZIP (Obsidian)',
  'tree.closeTab': 'Close the tab',
  'tree.delete': 'Delete from the structure',
  'tree.due': 'Due: {date}',
  'tree.props': 'Properties',
  'tree.propsCollapse': 'Collapse properties',
  'tree.batchAria': 'Selection actions',
  'tree.batchCount': 'Selected: {count}',
  'tree.batchClose': 'Close',
  'tree.batchInbox': 'Send to unsorted',
  'tree.batchDelete': 'Delete',
  'tree.batchClear': 'Clear the selection',
  'tree.confirmDeleteTitle': 'Delete from the structure',
  'tree.confirmDeleteSubtree':
    'Delete “{title}” with everything inside? The tabs will be closed.',
  'tree.confirmDeleteRow': 'Delete “{title}” from the structure? The open tab will be closed.',
  'tree.confirmDeleteBatch': 'Delete {label}? Nested items go with it and open tabs will close.',
  'tree.confirmDeleteMany': '{count} rows',
  'tree.confirmCloseTitle': 'Close the folder’s tabs',
  'tree.confirmClose': 'Close {count} open tabs from “{title}”?',
  'tree.confirmCloseLabel': 'Close',
  'tree.confirmOpenTitle': 'Open the folder’s tabs',
  'tree.confirmOpen': 'Open {count} tabs from “{title}”?',
  'tree.confirmOpenLabel': 'Open',

  'app.loading': 'Loading StructuredTabs…',

  'badge.noStatus': 'No status',
  'badge.tasks': 'Checklist: {done} of {total}',

  'props.pin': 'Keep',
  'props.pinOn': 'Stays when the tab closes',
  'props.pinOff': 'Delete when the tab closes',
  'props.status': 'Status',
  'props.dates': 'Dates',
  'props.start': 'Start',
  'props.due': 'End',
  'props.overdue': 'Overdue',
  'props.note': 'Note',
  'props.jira': 'Jira',
  'props.jiraEdit': 'Change the query',
  'props.notePlaceholder': 'A short note about this row…',
  'props.collapse': 'Collapse',
  'props.accent': 'Colour',
  'props.datePlaceholder': 'DD.MM.YYYY',
  'props.calendar': 'Calendar',
  'props.today': 'Today',
  'props.month': '{month} {year}',
  'props.prevMonth': 'Previous month',
  'props.nextMonth': 'Next month',
  'cal.month.1': 'January',
  'cal.month.2': 'February',
  'cal.month.3': 'March',
  'cal.month.4': 'April',
  'cal.month.5': 'May',
  'cal.month.6': 'June',
  'cal.month.7': 'July',
  'cal.month.8': 'August',
  'cal.month.9': 'September',
  'cal.month.10': 'October',
  'cal.month.11': 'November',
  'cal.month.12': 'December',
  'cal.mon': 'Mon',
  'cal.tue': 'Tue',
  'cal.wed': 'Wed',
  'cal.thu': 'Thu',
  'cal.fri': 'Fri',
  'cal.sat': 'Sat',
  'cal.sun': 'Sun',

  'inbox.title': 'Unsorted',
  'inbox.empty': 'Every open tab is filed into the structure.',
  'inbox.dropHint': 'Drop to take it out of the structure',

  'note.titleAria': 'Note title',
  'note.saved': 'Saved',
  'note.savedSeconds': '{count} s ago',
  'note.savedMinutes': '{count} min ago',
  'note.saving': 'Saving…',
  'note.modeVisual': 'Visual',
  'note.modeMarkdown': 'Markdown',
  'note.modeSplit': 'Split',
  'note.noId': 'No note link was given.',
  'note.notFound': 'The note is gone — it may have been deleted.',
  'note.dropHint': 'Drop to insert a link',
  'note.formatAria': 'Note formatting',
  'note.link': 'Link',
  'note.linkRemove': 'An empty address removes the link',
  'note.h1': 'Heading 1',
  'note.h2': 'Heading 2',
  'note.h3': 'Heading 3',
  'note.bold': 'Bold',
  'note.italic': 'Italic',
  'note.strike': 'Strikethrough',
  'note.code': 'Code',
  'note.bullet': 'Bulleted list',
  'note.ordered': 'Numbered list',
  'note.tasks': 'Checklist',
  'note.quote': 'Quote',
  'note.codeBlock': 'Code block',
  'note.rule': 'Divider',
  'note.table': 'Table',
  'note.tableInsert': 'Insert a table',
  'note.tableSize': '{rows} by {cols}',
  'note.tableMenu': 'Table controls',
  'note.tableRowAfter': 'Add row below',
  'note.tableRowBefore': 'Add row above',
  'note.tableColAfter': 'Add column right',
  'note.tableColBefore': 'Add column left',
  'note.tableToggleHeader': 'Toggle header row',
  'note.tableRows': 'Rows',
  'note.tableCols': 'Columns',
  'note.tableInsertAction': 'Insert',
  'note.tableDeleteRow': 'Delete row',
  'note.tableDeleteCol': 'Delete column',
  'note.tableDelete': 'Delete table',

  'node.defaultFolder': 'New folder',
  'node.defaultDoc': 'Note.md',
  'node.defaultTab': 'New tab',
  'node.fallbackTab': 'Tab',

  'jira.auth.session': 'Browser session (SSO)',
  'jira.auth.pat': 'Personal Access Token',
  'jira.testing': 'Checking…',
  'jira.noPermission': 'No permission to reach this server. Allow it in the prompt, or grant access in the browser’s extension settings.',
  'jira.badAddress': 'This server address could not be used. Check it, including the http:// or https:// part.',
  'jira.connectedAs': 'Connected as {name}',
  'jira.connected': 'Connected',
  'jira.connectionRemoved': 'The Jira connection was removed.',
  'jira.savedNoAccess': 'The address was saved, but access to the server was not granted.',
  'jira.folderTitle': 'Jira for “{title}”',
  'jira.connectionTitle': 'Connect to Jira',
  'jira.server': 'Server address',
  'jira.auth': 'Authentication',
  'jira.token': 'Token',
  'jira.jql': 'JQL',
  'jira.maxResults': 'At most this many issues',
  'jira.test': 'Test',
  'jira.detach': 'Detach from Jira',
  'jira.detachTitle': 'Detach the folder from Jira',
  'jira.detachMessage':
    'The folder stops mirroring the query. Decide what happens to the issues it brought in — your notes, subfolders and tabs are kept either way.',
  'jira.detachKeep': 'Keep the issues',
  'jira.detachRemove': 'Delete the issues',
  'jira.detachedKept': 'The folder no longer mirrors a query. Its issues stay as ordinary rows.',
  'jira.detachedRemoved': 'The folder no longer mirrors a query. Its issues were deleted.',
  'jira.removeConnection': 'Remove the connection',
  'jira.removeConnectionUsedBy': 'Used by {count} folders',
  'jira.configureConnection': 'Server settings…',
  'jira.setUpConnection': 'Set up a server…',
  'jira.noConnection': 'No Jira server yet',
  'jira.removeConnectionTitle': 'Remove the Jira connection',
  'jira.removeConnectionMessage':
    'The server address and the token are deleted. Folders that use this connection stay, but stop refreshing until a server is set up again.',
  'jira.folderMissing': 'The folder was not found.',
  'jira.connectionMissing': 'The Jira connection was not found.',
  'jira.error.captcha': 'Jira asks for a captcha. Sign in to Jira in this browser and retry.',
  'jira.error.unauthenticated': 'Jira did not authorise the request. Sign in or use a token.',
  'jira.error.forbidden': 'No access to Jira. Check the account or the token.',
  'jira.error.notFound': 'The Jira endpoint was not found. Check the server address.',
  'jira.error.rejected': 'Jira rejected the request: {detail}',
  'jira.error.badJql': 'Jira rejected the request. Check the JQL.',
  'jira.error.server': 'Jira answered with error {status}. Try again later.',
  'jira.error.status': 'Jira answered with error {status}.',
  'jira.error.timeout': 'Jira did not answer within 15 seconds.',
  'jira.error.network':
    'Could not reach Jira. Check the address and the permission for that site.',

  'export.untitled': 'Untitled',
  'export.nodeMissing': 'The row was not found.',

  'backup.error.notObject': 'This file is not a backup: an object was expected.',
  'backup.error.foreign': 'Unknown file format: this is not a StructuredTabs backup.',
  'backup.error.newer': 'The copy was made by a newer version ({version} > {current}).',
  'backup.error.workspaceId': 'Corrupt copy: a workspace has no identifier.',
  'backup.error.nodeId': 'Corrupt copy: a row has no identifier.',
  'backup.error.workspaceRef': 'Corrupt copy: a row points at a missing workspace.',
  'backup.error.parentRef': 'Corrupt copy: a row points at a missing parent.',
  'backup.error.date': 'Corrupt copy: the “{field}” field must be a string.',
  'backup.error.note': 'Corrupt copy: the row note must be a string.',
  'backup.error.labels': 'Corrupt copy: labels must be a list of strings.',
  'backup.error.doc': 'Corrupt copy: a note has no identifier or text.',
  'backup.error.arrays': 'Corrupt copy: the workspace, row or note list is missing.',
} as const;

export type TranslationKey = keyof typeof en;

const ru: Record<TranslationKey, string> = {
  'common.cancel': 'Отмена',
  'common.close': 'Закрыть',
  'common.delete': 'Удалить',
  'common.save': 'Сохранить',
  'common.ok': 'ОК',
  'common.confirm': 'Подтвердить',
  'common.clear': 'Очистить',
  'common.reset': 'Сбросить',
  'common.untitled': 'Без названия',
  'common.expand': 'Развернуть',
  'common.collapse': 'Свернуть',

  'accent.slate': 'Серый',
  'accent.red': 'Красный',
  'accent.orange': 'Оранжевый',
  'accent.amber': 'Жёлтый',
  'accent.green': 'Зелёный',
  'accent.teal': 'Бирюзовый',
  'accent.blue': 'Синий',
  'accent.purple': 'Фиолетовый',

  'status.todo': 'To Do',
  'status.in_progress': 'In Progress',
  'status.blocked': 'Blocked',
  'status.done': 'Done',

  'filter.active': 'Открытые',
  'filter.closed': 'Закрытые',
  'filter.docs': 'Заметки',
  'filter.group.tabs': 'Вкладки',
  'filter.group.type': 'Тип',
  'filter.group.status': 'Статус',

  'workspace.defaultName': 'Работа',
  'workspace.switch': 'Переключить пространство',
  'workspace.none': 'Нет пространства',
  'workspace.menu': 'Пространства',
  'workspace.new': 'Новое пространство',
  'workspace.rename': 'Переименовать',
  'workspace.closeTabs': 'Закрыть все вкладки',
  'workspace.placement': 'Новые вкладки из вкладки',
  'workspace.placement.child': 'Внутри исходной',
  'workspace.placement.sibling': 'Рядом с исходной',
  'workspace.placement.inbox': 'В нераспределённые',
  'workspace.container': 'Контейнер пространства',
  'workspace.noContainer': 'Без контейнера',
  'workspace.data': 'Данные пространства',
  'workspace.importZip': 'Импортировать из ZIP (новое пространство)',
  'workspace.exportBackup': 'Сохранить копию в файл',
  'workspace.importBackup': 'Восстановить из копии',
  'workspace.importFolder': 'Импортировать папку .md',
  'workspace.jira': 'Подключение к Jira',
  'workspace.delete': 'Удалить пространство',
  'workspace.confirmDelete': 'Подтверждать удаление',
  'workspace.createTitle': 'Новое пространство',
  'workspace.createMessage': 'Название появится в переключателе слева сверху.',
  'workspace.createValue': 'Новое пространство',
  'workspace.createConfirm': 'Создать',
  'workspace.cannotDeleteLast': 'Нельзя удалить последнее пространство.',
  'workspace.deleteTitle': 'Удалить пространство',
  'workspace.deleteMessage': 'Удалить «{name}» со всеми папками и заметками?',
  'workspace.restoreTitle': 'Восстановить из копии',
  'workspace.restoreMessage':
    'Заменить все пространства данными из копии? Сейчас: {workspaces} простр., {nodes} узлов.',
  'workspace.restoreConfirm': 'Заменить',
  'workspace.restored': 'Восстановлено: {workspaces} простр., {nodes} узлов, {docs} заметок.',
  'workspace.readFailed': 'Не удалось прочитать файл.',
  'workspace.importEmpty': 'В папке не нашлось файлов .md.',
  'workspace.importFallbackName': 'Импорт',
  'workspace.imported': 'Импортировано: {docs} заметок, {nodes} узлов.',
  'workspace.importFailed': 'Не удалось импортировать папку.',
  'workspace.zipFailed': 'Не удалось собрать архив.',
  'workspace.importNoManifest': 'В архиве нет пространства StructuredTabs.',
  'workspace.importNewer': 'Архив создан более новой версией StructuredTabs.',
  'workspace.exportZip': 'Экспортировать пространство в ZIP',

  'settings.title': 'Настройки',
  'settings.placement': 'Новые вкладки из вкладки',
  'settings.placement.child': 'Внутри исходной',
  'settings.placement.sibling': 'Рядом с исходной',
  'settings.placement.inbox': 'В нераспределённые',
  'settings.container': 'Контейнер пространства',
  'settings.noContainer': 'Без контейнера',
  'settings.autoBind': 'Подхватывать открытые закладки',
  'settings.confirmDelete': 'Подтверждать удаление',
  'settings.language': 'Язык',
  'settings.backup': 'Резервная копия базы',
  'settings.exportBackup': 'Сохранить полную копию (.zip)',
  'settings.importBackup': 'Восстановить из копии',
  'settings.snapshots': 'Автоматические снимки',
  'settings.snapshotHint': 'Заменить базу этим снимком',
  'settings.snapshot.window_close': 'Перед закрытием окна',
  'settings.snapshot.before_restore': 'Перед восстановлением',
  'settings.snapshot.manual': 'Ручной снимок',
  'settings.snapshotNow': 'Сделать снимок сейчас',
  'settings.snapshotSaved': 'Снимок сохранён.',
  'settings.restoreSnapshotTitle': 'Восстановить снимок',
  'settings.restoreSnapshotMessage':
    'Заменить всю базу этим снимком? Текущее состояние сначала сохранится.',

  'toolbar.pinActiveTab': 'Закрепить текущую вкладку здесь',
  'toolbar.newFolder': 'Новая папка',
  'toolbar.newDoc': 'Новая заметка',
  'toolbar.newTab': 'Открыть новую вкладку здесь',
  'toolbar.collapseAll': 'Свернуть всё',
  'toolbar.filter': 'Фильтр и поиск',
  'toolbar.inbox': 'Показать нераспределённые вкладки',
  'toolbar.searchPlaceholder': 'Фильтр по заголовку, ссылке и тексту заметок',

  'tree.aria': 'Структура вкладок',
  'tree.nothingFound': 'Ничего не найдено',
  'tree.empty': 'Пусто. Создайте папку или перетащите вкладку из списка ниже.',
  'tree.dropHere': 'Перетащите вкладку сюда',
  'tree.alreadyFiled': 'Эта вкладка уже есть в структуре.',
  'tree.emptyTab': 'Новая вкладка',
  'tree.emptyFolder': 'Новая папка',
  'tree.emptyNote': 'Новая заметка',
  'tree.rootDrop': 'Перетащите сюда, чтобы переместить на верхний уровень',
  'tree.lock.locked': 'Адрес закреплён — нажмите, чтобы открепить',
  'tree.lock.unlocked': 'Закрепить адрес (режим закладки)',
  'tree.closeSubtree': 'Закрыть все открытые вкладки папки',
  'tree.openSubtree': 'Открыть все закрытые вкладки папки',
  'tree.accent': 'Цвет акцента',
  'tree.setStatus': 'Статус: нажмите, чтобы изменить',
  'tree.paletteClear': 'Сбросить (наследовать от папки)',
  'tree.jiraRefresh': 'Обновить из Jira',
  'tree.jiraConfigure': 'Подключить JQL-запрос Jira',
  'tree.jiraSettings': 'Настройки запроса Jira',
  'tree.jiraSyncing': 'Обновление…',
  'tree.jiraBlock': 'Jira · {count}',
  'tree.jiraBlockToggle': 'Свернуть или развернуть список из запроса',
  'tree.jiraSummary': 'Jira: задач {total}, новых {created}, обновлено {updated}',
  'tree.jiraSummarySame': 'Jira: задач {total}, без изменений',
  'tree.jiraAll': 'Обновить все папки Jira',
  'tree.jiraAllSummary': 'Обновлено папок Jira: {folders}, новых задач: {created}',
  'tree.jiraAllNone': 'В этом пространстве нет папок Jira',
  'tree.exportZip': 'Экспортировать в ZIP (Obsidian)',
  'tree.closeTab': 'Закрыть вкладку',
  'tree.delete': 'Удалить из структуры',
  'tree.due': 'Срок: {date}',
  'tree.props': 'Свойства',
  'tree.propsCollapse': 'Свернуть свойства',
  'tree.batchAria': 'Действия с выделением',
  'tree.batchCount': 'Выбрано: {count}',
  'tree.batchClose': 'Закрыть',
  'tree.batchInbox': 'В нераспределённые',
  'tree.batchDelete': 'Удалить',
  'tree.batchClear': 'Снять выделение',
  'tree.confirmDeleteTitle': 'Удалить из структуры',
  'tree.confirmDeleteSubtree':
    'Удалить «{title}» вместе со всем содержимым? Вкладки будут закрыты.',
  'tree.confirmDeleteRow':
    'Удалить «{title}» из структуры? Открытая вкладка будет закрыта.',
  'tree.confirmDeleteBatch': 'Удалить {label}? Вложенное тоже будет удалено, вкладки закроются.',
  'tree.confirmDeleteMany': '{count} узлов',
  'tree.confirmCloseTitle': 'Закрыть вкладки папки',
  'tree.confirmClose': 'Закрыть {count} открытых вкладок из «{title}»?',
  'tree.confirmCloseLabel': 'Закрыть',
  'tree.confirmOpenTitle': 'Открыть вкладки папки',
  'tree.confirmOpen': 'Открыть {count} вкладок из «{title}»?',
  'tree.confirmOpenLabel': 'Открыть',

  'app.loading': 'Загрузка StructuredTabs…',

  'badge.noStatus': 'Без статуса',
  'badge.tasks': 'Чеклист: {done} из {total}',

  'props.pin': 'Сохранение',
  'props.pinOn': 'Останется после закрытия',
  'props.pinOff': 'Удалится вместе с вкладкой',
  'props.status': 'Статус',
  'props.dates': 'Сроки',
  'props.start': 'Начало',
  'props.due': 'Окончание',
  'props.overdue': 'Просрочено',
  'props.note': 'Заметка',
  'props.jira': 'Jira',
  'props.jiraEdit': 'Изменить запрос',
  'props.notePlaceholder': 'Короткая заметка к строке…',
  'props.collapse': 'Свернуть',
  'props.accent': 'Цвет',
  'props.datePlaceholder': 'ДД.ММ.ГГГГ',
  'props.calendar': 'Календарь',
  'props.today': 'Сегодня',
  'props.month': '{month} {year}',
  'props.prevMonth': 'Предыдущий месяц',
  'props.nextMonth': 'Следующий месяц',
  'cal.month.1': 'Январь',
  'cal.month.2': 'Февраль',
  'cal.month.3': 'Март',
  'cal.month.4': 'Апрель',
  'cal.month.5': 'Май',
  'cal.month.6': 'Июнь',
  'cal.month.7': 'Июль',
  'cal.month.8': 'Август',
  'cal.month.9': 'Сентябрь',
  'cal.month.10': 'Октябрь',
  'cal.month.11': 'Ноябрь',
  'cal.month.12': 'Декабрь',
  'cal.mon': 'Пн',
  'cal.tue': 'Вт',
  'cal.wed': 'Ср',
  'cal.thu': 'Чт',
  'cal.fri': 'Пт',
  'cal.sat': 'Сб',
  'cal.sun': 'Вс',

  'inbox.title': 'Нераспределённые',
  'inbox.empty': 'Все открытые вкладки разложены по структуре.',
  'inbox.dropHint': 'Отпустите, чтобы убрать из структуры',

  'note.titleAria': 'Название заметки',
  'note.saved': 'Сохранено',
  'note.savedSeconds': '{count} с назад',
  'note.savedMinutes': '{count} мин назад',
  'note.saving': 'Сохранение…',
  'note.modeVisual': 'Визуальный',
  'note.modeMarkdown': 'Markdown',
  'note.modeSplit': 'Сплит',
  'note.noId': 'Ссылка на заметку не указана.',
  'note.notFound': 'Заметка не найдена — возможно, она была удалена.',
  'note.dropHint': 'Отпустите, чтобы вставить ссылку',
  'note.formatAria': 'Форматирование заметки',
  'note.link': 'Ссылка',
  'note.linkRemove': 'Пустой адрес убирает ссылку',
  'note.h1': 'Заголовок 1',
  'note.h2': 'Заголовок 2',
  'note.h3': 'Заголовок 3',
  'note.bold': 'Жирный',
  'note.italic': 'Курсив',
  'note.strike': 'Зачёркнутый',
  'note.code': 'Код',
  'note.bullet': 'Маркированный список',
  'note.ordered': 'Нумерованный список',
  'note.tasks': 'Чеклист',
  'note.quote': 'Цитата',
  'note.codeBlock': 'Блок кода',
  'note.rule': 'Разделитель',
  'note.table': 'Таблица',
  'note.tableInsert': 'Вставить таблицу',
  'note.tableSize': '{rows} на {cols}',
  'note.tableMenu': 'Действия с таблицей',
  'note.tableRowAfter': 'Добавить строку ниже',
  'note.tableRowBefore': 'Добавить строку выше',
  'note.tableColAfter': 'Добавить столбец справа',
  'note.tableColBefore': 'Добавить столбец слева',
  'note.tableToggleHeader': 'Строка заголовков',
  'note.tableRows': 'Строк',
  'note.tableCols': 'Столбцов',
  'note.tableInsertAction': 'Вставить',
  'note.tableDeleteRow': 'Удалить строку',
  'note.tableDeleteCol': 'Удалить столбец',
  'note.tableDelete': 'Удалить таблицу',

  'node.defaultFolder': 'Новая папка',
  'node.defaultDoc': 'Заметка.md',
  'node.defaultTab': 'Новая вкладка',
  'node.fallbackTab': 'Вкладка',

  'jira.auth.session': 'Сессия браузера (SSO)',
  'jira.auth.pat': 'Personal Access Token',
  'jira.testing': 'Проверяю…',
  'jira.noPermission': 'Нет разрешения на доступ к этому серверу. Разрешите его в запросе или в настройках расширения.',
  'jira.badAddress': 'Не удалось использовать этот адрес сервера. Проверьте его вместе с началом http:// или https://.',
  'jira.connectedAs': 'Подключено как {name}',
  'jira.connected': 'Подключено',
  'jira.connectionRemoved': 'Подключение к Jira удалено.',
  'jira.savedNoAccess': 'Адрес сохранён, но доступ к серверу не выдан.',
  'jira.folderTitle': 'Jira для папки «{title}»',
  'jira.connectionTitle': 'Подключение к Jira',
  'jira.server': 'Адрес сервера',
  'jira.auth': 'Авторизация',
  'jira.token': 'Токен',
  'jira.jql': 'JQL',
  'jira.maxResults': 'Не больше задач',
  'jira.test': 'Проверить',
  'jira.detach': 'Отвязать от Jira',
  'jira.detachTitle': 'Отвязать папку от Jira',
  'jira.detachMessage':
    'Папка перестанет отражать запрос. Что сделать с задачами, которые он принёс? Заметки, подпапки и вкладки в папке сохранятся в любом случае.',
  'jira.detachKeep': 'Оставить задачи',
  'jira.detachRemove': 'Удалить задачи',
  'jira.detachedKept': 'Папка больше не отражает запрос. Задачи остались обычными строками.',
  'jira.detachedRemoved': 'Папка больше не отражает запрос. Задачи удалены.',
  'jira.removeConnection': 'Удалить подключение',
  'jira.removeConnectionUsedBy': 'Используется папками: {count}',
  'jira.configureConnection': 'Настроить сервер…',
  'jira.setUpConnection': 'Настроить сервер…',
  'jira.noConnection': 'Сервер Jira ещё не настроен',
  'jira.removeConnectionTitle': 'Удалить подключение к Jira',
  'jira.removeConnectionMessage':
    'Адрес сервера и токен будут удалены. Папки, которые использовали это подключение, останутся, но перестанут обновляться до новой настройки сервера.',
  'jira.folderMissing': 'Папка не найдена.',
  'jira.connectionMissing': 'Подключение к Jira не найдено.',
  'jira.error.captcha': 'Jira требует капчу. Войдите в Jira в этом браузере и повторите.',
  'jira.error.unauthenticated':
    'Jira не авторизовала запрос. Войдите в Jira в браузере или используйте токен.',
  'jira.error.forbidden': 'Нет доступа к Jira. Проверьте права пользователя или токен.',
  'jira.error.notFound': 'Эндпоинт Jira не найден. Проверьте адрес сервера.',
  'jira.error.rejected': 'Jira отклонила запрос: {detail}',
  'jira.error.badJql': 'Jira отклонила запрос. Проверьте JQL.',
  'jira.error.server': 'Jira ответила ошибкой {status}. Попробуйте позже.',
  'jira.error.status': 'Jira ответила ошибкой {status}.',
  'jira.error.timeout': 'Jira не ответила за 15 секунд.',
  'jira.error.network':
    'Не удалось связаться с Jira. Проверьте адрес и разрешение на доступ к сайту.',

  'export.untitled': 'Без названия',
  'export.nodeMissing': 'Узел не найден.',

  'backup.error.notObject': 'Файл не похож на резервную копию: ожидался объект.',
  'backup.error.foreign': 'Неизвестный формат файла: это не резервная копия StructuredTabs.',
  'backup.error.newer': 'Копия сделана более новой версией расширения ({version} > {current}).',
  'backup.error.workspaceId': 'Повреждённая копия: пространство без идентификатора.',
  'backup.error.nodeId': 'Повреждённая копия: узел без идентификатора.',
  'backup.error.workspaceRef': 'Повреждённая копия: узел ссылается на несуществующее пространство.',
  'backup.error.parentRef': 'Повреждённая копия: узел ссылается на несуществующего родителя.',
  'backup.error.date': 'Повреждённая копия: поле «{field}» должно быть строкой.',
  'backup.error.note': 'Повреждённая копия: заметка узла должна быть строкой.',
  'backup.error.labels': 'Повреждённая копия: лейблы должны быть списком строк.',
  'backup.error.doc': 'Повреждённая копия: заметка без идентификатора или текста.',
  'backup.error.arrays': 'Повреждённая копия: нет списка пространств, узлов или заметок.',
};

const DICTIONARIES: Record<Language, Record<TranslationKey, string>> = { en, ru };

export const LANGUAGES: ReadonlyArray<{ value: Language | 'auto'; label: string }> = [
  { value: 'auto', label: 'Auto' },
  { value: 'en', label: 'English' },
  { value: 'ru', label: 'Русский' },
];

/** Language of the browser's own interface, mapped onto the supported set. */
export function detectLanguage(): Language {
  const raw =
    (typeof navigator !== 'undefined' && navigator.language) ||
    (typeof browser !== 'undefined' && browser.i18n?.getUILanguage?.()) ||
    '';
  return String(raw).toLowerCase().startsWith('ru') ? 'ru' : 'en';
}

/**
 * The language a document should show, from the stored setting.
 *
 * Every document resolves this for itself rather than inheriting it: the panel
 * and the note page are separate pages with their own `navigator.language`, so a
 * page that only read the browser locale could disagree with the one that opened
 * it. `auto` means the browser; an explicit choice wins everywhere.
 */
export function resolveLanguage(setting: LanguageSetting | undefined): Language {
  return !setting || setting === 'auto' ? detectLanguage() : setting;
}

let current: Language | null = null;
const listeners = new Set<() => void>();

function applyDocumentLanguage(language: Language): void {
  if (typeof document !== 'undefined') document.documentElement.lang = language;
}

/** The language every `t()` call uses right now. */
export function getLanguage(): Language {
  if (!current) {
    current = detectLanguage();
    applyDocumentLanguage(current);
  }
  return current;
}

/** Switches the interface language and re-renders every subscribed component. */
export function setLanguage(language: Language): void {
  const next = DICTIONARIES[language] ? language : 'en';
  applyDocumentLanguage(next);
  if (current === next) return;
  current = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** React view of the language, so a switch repaints the panel immediately. */
export function useLanguage(): Language {
  return useSyncExternalStore(subscribe, getLanguage, getLanguage);
}

function interpolate(template: string, params?: Record<string, string | number>): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in params ? String(params[key]) : match,
  );
}

/**
 * Looks a string up in the active dictionary.
 *
 * The key is checked at compile time, which is what keeps a renamed string from
 * silently disappearing from one language only.
 */
export function t(
  key: TranslationKey,
  params?: Record<string, string | number>,
): string {
  const dictionary = DICTIONARIES[getLanguage()] ?? en;
  return interpolate(dictionary[key] ?? en[key] ?? key, params);
}
