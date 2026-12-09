/**
 * Automatic snapshots of the whole database.
 *
 * The tree is the only place where the user's notes live, so the destructive
 * paths keep a recent copy behind them: closing a window, which arrives as a
 * burst of tab removals nobody asked to lose, and replacing the database with a
 * restored backup. The ring keeps the last few snapshots rather than one: a
 * second window closed half a minute later must not erase the first structure.
 *
 * A snapshot is a `BackupFile`, validated by the same `parseBackup` used for a
 * file from disk. That is deliberate: an unreadable snapshot is worse than no
 * snapshot, because it looks like a safety net.
 */
import { db } from './db';
import { backupFileName, createBackup, restoreBackup, type BackupFile } from './backup';
import type { RestoreResult } from './backup';
import { uid } from './db';

export type SnapshotReason = 'window_close' | 'before_restore' | 'manual';

export interface AutoSnapshot {
  id: string;
  reason: SnapshotReason;
  createdAt: number;
  /** Row and note counts, kept outside the payload so the menu can list it. */
  nodes: number;
  docs: number;
  backup: BackupFile;
}

export const SNAPSHOT_META_KEY = 'autoSnapshots';

/**
 * Three is enough to survive a few mistakes without letting a stale ring grow:
 * each entry is a full copy of every workspace, row and note, and the menu that
 * lists them has to stay readable in a 380px sidebar.
 */
const MAX_SNAPSHOTS = 3;

export async function listAutoSnapshots(): Promise<AutoSnapshot[]> {
  const row = await db.meta.get(SNAPSHOT_META_KEY);
  const value = row?.value;
  if (!Array.isArray(value)) return [];
  return (value as AutoSnapshot[])
    .filter((snapshot) => snapshot && typeof snapshot.id === 'string')
    .sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * Captures the database and pushes it onto the ring.
 *
 * Synchronous ordering matters at the call site: the first `tabs.onRemoved`
 * event of a closing window has to snapshot before any node is dropped, so the
 * caller awaits this instead of firing it off.
 */
export async function saveAutoSnapshot(reason: SnapshotReason): Promise<AutoSnapshot> {
  const backup = await createBackup();
  const snapshot: AutoSnapshot = {
    id: uid(),
    reason,
    createdAt: Date.now(),
    nodes: backup.nodes.length,
    docs: backup.docs.length,
    backup,
  };
  const existing = await listAutoSnapshots();
  const next = [snapshot, ...existing].slice(0, MAX_SNAPSHOTS);
  await db.meta.put({ key: SNAPSHOT_META_KEY, value: next });
  return snapshot;
}

/**
 * Puts a snapshot back, replacing the database.
 *
 * A restore goes through `parseBackup` even though the payload was written by
 * this extension: the snapshot may have been stored by an older build, and
 * half-writing a corrupt one is exactly the failure the ring exists to undo.
 */
export async function restoreFromSnapshot(id: string): Promise<RestoreResult> {
  const snapshot = (await listAutoSnapshots()).find((item) => item.id === id);
  if (!snapshot) throw new Error('snapshot missing');
  const parsed = parseSnapshot(snapshot.backup);
  return restoreBackup(parsed);
}

/** Local re-export keeps the import list of this module short and explicit. */
import { parseBackup } from './backup';

function parseSnapshot(backup: BackupFile): BackupFile {
  return parseBackup(backup);
}

/**
 * Restores a backup file, keeping the database it replaces on the ring first.
 *
 * Every restore goes through here rather than calling `restoreBackup` directly:
 * the menu offers “undo my last restore”, and that only exists if the previous
 * contents were captured before the tables were cleared.
 */
export async function restoreBackupKeepingSnapshot(backup: BackupFile): Promise<RestoreResult> {
  await saveAutoSnapshot('before_restore');
  return restoreBackup(parseBackup(backup));
}

/** Human-readable file name if a snapshot is ever written out by hand. */
export function snapshotFileName(snapshot: AutoSnapshot): string {
  return backupFileName(new Date(snapshot.createdAt)).replace('.json', '-snapshot.json');
}
