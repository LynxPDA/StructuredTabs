/**
 * Cross-context change notification for the panel, the editor page and the
 * background worker. IndexedDB itself is shared, but a Dexie query only
 * re-runs when the same page observes the write: the Inbox, for instance,
 * reads live browser tabs, so it has to be told that a node was unbound.
 */
const CHANNEL = 'structured-tabs-sync';

/**
 * One channel per context, created on first use.
 *
 * Building a channel per broadcast leaked one per write: every title change and
 * every tab activation left a live `BroadcastChannel` behind, each holding its
 * port open for the lifetime of the page. The channel carries no state, so a
 * single instance serves every message.
 */
let sender: BroadcastChannel | null = null;

function senderChannel(): BroadcastChannel | null {
  if (sender) return sender;
  try {
    sender = new BroadcastChannel(CHANNEL);
  } catch {
    return null;
  }
  return sender;
}

export function broadcastChange(): void {
  try {
    senderChannel()?.postMessage({ type: 'changed' });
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
