import { createContext, useContext } from 'react';

export type DropPosition = 'before' | 'inside' | 'after';

export type DragSource =
  | {
      kind: 'node';
      nodeId: string;
      workspaceId: string;
      /**
       * Every row that travels with the grabbed one.
       *
       * Dragging a row of a multi-row selection moves the whole selection, so the
       * payload carries it: the drop handler only sees the source, and asking the
       * panel for "what was selected a moment ago" would race the pointer.
       */
      nodeIds?: string[];
    }
  | {
      kind: 'inbox';
      tabId: number;
      title: string;
      url: string;
      /**
       * Every tab that travels with the grabbed one.
       *
       * Dragging a row of a multi-row selection in the Inbox files the whole
       * selection, in the order the Inbox lists it. The payload is built at drag
       * start, so it is the state the user grabbed rather than whatever happens
       * to be selected when the pointer is released.
       */
      tabIds?: number[];
    };

export interface DropState {
  targetId: string | null;
  position: DropPosition;
  /** True when the drop target is the empty area of the tree (append to root). */
  rootDrop: boolean;
  /** Folder id when hovering a Jira block separator to drop above the block. */
  jiraFolderId?: string | null;
  /** Folder id when hovering a block's closing line to drop below the block. */
  jiraAfterFolderId?: string | null;
}

export const DndStateContext = createContext<DropState>({
  targetId: null,
  position: 'inside',
  rootDrop: false,
  jiraFolderId: null,
  jiraAfterFolderId: null,
});

export function useDropState(): DropState {
  return useContext(DndStateContext);
}

/**
 * Restores the typed drag payload from Pragmatic DnD.
 *
 * SAFETY: `source.data` is produced by our own `getInitialData()` callbacks
 * (`TreeRow`, `InboxPanel`) inside the same document; the drag adapter only
 * widens it to `Record<string, unknown>`, so the declared shape holds.
 */
export function asDragSource(data: Record<string | symbol, unknown>): DragSource {
  return data as unknown as DragSource;
}

export interface DropTargetData {
  targetId?: string;
  position?: DropPosition;
  root?: boolean;
  /** Folder id when the target is that folder's Jira block separator. */
  jiraFolderId?: string;
  /** Folder id when the target is the closing line under a Jira block. */
  jiraAfterFolderId?: string;
}

/**
 * Reads the drop payload written by `TreeRow` / the root drop zone.
 *
 * SAFETY: `target.data` comes from our own `dropTargetForElements().getData()`
 * in this document; nothing else can register a drop target in the sidebar.
 */
export function asDropTargetData(data: Record<string | symbol, unknown>): DropTargetData {
  return data as unknown as DropTargetData;
}

/**
 * Splits a row's rectangle into three horizontal bands: reorder before,
 * nest inside, reorder after. The middle band is only taken when the target
 * can actually contain children.
 */
export function dropPositionFor(
  rect: DOMRect,
  clientY: number,
  canContain: boolean,
): DropPosition {
  const offset = clientY - rect.top;
  if (!canContain) return offset < rect.height / 2 ? 'before' : 'after';
  if (offset < rect.height * 0.3) return 'before';
  if (offset > rect.height * 0.7) return 'after';
  return 'inside';
}
