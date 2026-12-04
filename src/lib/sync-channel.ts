/**
 * Cross-context change notification for the panel, the editor page and the
 * background worker. IndexedDB itself is shared, but a Dexie query only
 * re-runs when the same page observes the write: the Inbox, for instance,
 * reads live browser tabs, so it has to be told that a node was unbound.
 */
const CHANNEL = 'structured-tabs-sync';

export function broadcastChange(): void {
  try {
    new BroadcastChannel(CHANNEL).postMessage({ type: 'changed' });
  } catch {
    /* BroadcastChannel unavailable */
  }
}

export function subscribeToChanges(handler: () => void): () => void {
  let channel: BroadcastChannel;
  try {
    channel = new BroadcastChannel(CHANNEL);
  } catch {
    return () => undefined;
  }
  channel.onmessage = handler;
  return () => channel.close();
}
