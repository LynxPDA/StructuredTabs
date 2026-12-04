import { defineBackground } from 'wxt/utils/define-background';
import { createTabSync } from '@/lib/tab-sync';

export default defineBackground(() => {
  void (async () => {
    try {
      // Resolves once the initial reconcile pass finished.
      await createTabSync();
    } catch (error: unknown) {
      // A rejected top-level promise in a service worker is silent otherwise.
      console.error('[StructuredTabs] tab sync failed to start', error);
    }
  })();
});
