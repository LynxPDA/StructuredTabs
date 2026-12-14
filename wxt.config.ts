import { defineConfig } from 'wxt';
import pkg from './package.json';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  srcDir: 'src',
  publicDir: 'public',
  manifestVersion: 3,
  manifest: ({ browser }) => {
    const isFirefox = browser === 'firefox';
    return {
      name: 'StructuredTabs',
      // Chrome reads `__MSG_*` only when a `_locales` default exists; the
      // English string is the same one bundled in `public/_locales/en`.
      default_locale: 'en',
      description: '__MSG_ext_description__',
      version: pkg.version,
      permissions: [
        'tabs',
        'storage',
        'unlimitedStorage',
        /*
         * `webNavigation` is what tells a link clicked on a page from one opened
         * by another application. `tab.openerTabId` cannot: Chrome sets it on
         * external launches too, so a link from Telegram was filed as a child of
         * whatever tab happened to be in front. Only
         * `onCreatedNavigationTarget` fires for a real in-page navigation.
         */
        'webNavigation',
        /*
         * `cookies` and `contextualIdentities` used to sit here for the workspace
         * container setting. Both are gone with it: `cookies` granted the ability
         * to read every site's cookies, and asking for that without using it is
         * the kind of warning a reviewer reads as a smell.
         */
        ...(isFirefox ? ['sessions'] : ['sidePanel']),
      ],
      // Jira runs on a host only the user knows, so the access is optional and
      // requested on save. Declared broadly because the install address differs
      // for every on-premise instance.
      optional_host_permissions: ['https://*/*', 'http://*/*'],
      commands: {
        'toggle-panel': {
          suggested_key: { default: 'Alt+Shift+S' },
          description: '__MSG_command_toggle_panel__',
        },
      },
      ...(isFirefox
        ? {
            browser_specific_settings: {
              gecko: {
                /*
                 * The ID must be unique on AMO. `structuredtabs@local` was a
                 * placeholder and is already registered there — AMO answers it
                 * with `Duplicate add-on ID found` and refuses the upload. An
                 * address on a domain the author controls is the recommended
                 * shape, and it cannot collide with anyone else's.
                 */
                id: 'structuredtabs@lynxpda.github.io',
                // `data_collection_permissions` (required for new AMO listings)
                // landed in Firefox 140, so the floor has to be raised with it.
                strict_min_version: '140.0',
                data_collection_permissions: {
                  required: ['none'],
                },
              },
              // No `gecko_android` here on purpose. The key is the declaration
              // itself: with it AMO offers the add-on on Firefox for Android,
              // where there is no sidebar at all and the extension would install
              // as an invisible background worker with tab permissions.
              // Absence of the key is what keeps it desktop-only.
            },
            sidebar_action: {
              default_panel: 'sidepanel.html',
              default_title: 'StructuredTabs',
              open_at_install: true,
            },
            /*
             * Without a toolbar button Firefox offers no one-click way to the
             * panel: the sidebar entry sits two menus deep. Chromium already has
             * `action`; declaring it here gives Firefox the same button, and
             * `tab-sync` turns its click into a sidebar toggle.
             */
            action: {
              default_title: 'StructuredTabs',
            },
          }
        : {
            side_panel: {
              default_path: 'sidepanel.html',
            },
            action: {
              default_title: 'StructuredTabs',
            },
          }),
    };
  },
});
