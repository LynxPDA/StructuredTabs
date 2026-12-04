import { defineConfig } from 'wxt';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  srcDir: 'src',
  publicDir: 'public',
  manifestVersion: 3,
  manifest: ({ browser }) => {
    const isFirefox = browser === 'firefox';
    return {
      name: 'StructuredTabs',
      description:
        'Jira Structure-style tab tree with folders, sleeping tabs and Markdown notes.',
      version: '0.1.0',
      permissions: [
        'tabs',
        'storage',
        'unlimitedStorage',
        ...(isFirefox ? ['sessions'] : ['sidePanel']),
      ],
      // Jira runs on a host only the user knows, so the access is optional and
      // requested on save. Declared broadly because the install address differs
      // for every on-premise instance.
      optional_host_permissions: ['https://*/*', 'http://*/*'],
      commands: {
        'toggle-panel': {
          suggested_key: { default: 'Alt+Shift+S' },
          description: 'Show / hide StructuredTabs panel',
        },
      },
      ...(isFirefox
        ? {
            browser_specific_settings: {
              gecko: {
                id: 'structuredtabs@local',
                // `data_collection_permissions` (required for new AMO listings)
                // landed in Firefox 140, so the floor has to be raised with it.
                strict_min_version: '140.0',
                data_collection_permissions: {
                  required: ['none'],
                },
              },
              // `side_panel` is desktop-only, and the toolbar action lives in the
              // menu on Android, so the extension is not offered there.
              gecko_android: {
                strict_min_version: '142.0',
              },
            },
            sidebar_action: {
              default_panel: 'sidepanel.html',
              default_title: 'StructuredTabs',
              open_at_install: true,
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
