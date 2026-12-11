/**
 * Toolbar menus and the Inbox toggle.
 *
 * Three behaviours that were wrong in the same corner of the panel: the
 * "Show unsorted tabs" button duplicated a header that already collapses the
 * list, and both toolbar menus ignored a second click on their own anchor —
 * `mousedown` shut the menu and the `click` that followed reopened it, so the
 * button never closed what it had opened.
 *
 *   npm run build:chrome && node scripts/e2e-menus.mjs
 */
import path from 'node:path';
import puppeteer from 'puppeteer';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXT = path.join(ROOT, '.output/chrome-mv3');

async function extensionIdOf(browser) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const worker = browser.targets().find((t) => t.type() === 'service_worker');
    const match = worker && /^chrome-extension:\/\/([a-z]+)\//.exec(worker.url());
    if (match) return match[1];
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('extension service worker never appeared');
}

const browser = await puppeteer.launch({
  headless: true,
  args: [
    `--disable-extensions-except=${EXT}`,
    `--load-extension=${EXT}`,
    '--no-sandbox',
    '--disable-dev-shm-usage',
  ],
  protocolTimeout: 60000,
});

let failures = 0;
const check = (label, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  ${detail}` : ''}`);
  if (!ok) failures += 1;
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  const id = await extensionIdOf(browser);
  const panel = await browser.newPage();
  await panel.setViewport({ width: 380, height: 620 });
  await panel.goto(`chrome-extension://${id}/sidepanel.html`);
  await wait(900);

  const state = () =>
    panel.evaluate(() => {
      const buttons = [...document.querySelectorAll('.toolbar__row .icon-button')];
      return {
        workspaceMenu: Boolean(document.querySelector('.menu:not(.menu--settings)')),
        settingsMenu: Boolean(document.querySelector('.menu--settings')),
        inboxButton: buttons.some((b) =>
          /unsorted|нераспредел/i.test(b.getAttribute('title') ?? ''),
        ),
        inboxPanel: Boolean(document.querySelector('.inbox')),
      };
    });

  const start = await state();
  check('no button for the Inbox in the toolbar', start.inboxButton === false);
  check('the Inbox panel is on screen without that button', start.inboxPanel === true);
  check('both menus start closed', !start.workspaceMenu && !start.settingsMenu);

  await panel.click('.workspace-select');
  await wait(200);
  check('the workspace menu opens', (await state()).workspaceMenu === true);
  await panel.click('.workspace-select');
  await wait(200);
  check('clicking the same button closes it', (await state()).workspaceMenu === false);

  await panel.click('.workspace-select');
  await wait(200);
  await panel.click('[aria-label="Настройки"]');
  await wait(200);
  const swapped = await state();
  check(
    'opening settings closes the workspace menu',
    swapped.settingsMenu === true && swapped.workspaceMenu === false,
    JSON.stringify(swapped),
  );

  await panel.click('[aria-label="Настройки"]');
  await wait(200);
  check('clicking the gear again closes it', (await state()).settingsMenu === false);

  // A click on empty tree space is outside both menus and both buttons.
  await panel.click('[aria-label="Настройки"]');
  await wait(200);
  await panel.mouse.click(190, 500);
  await wait(250);
  check('a click outside closes the settings', (await state()).settingsMenu === false);

  // The gear's `title` used to vanish while open, so the probe reads the label.
  await panel.click('[aria-label="Настройки"]');
  await wait(250);
  const toggles = await panel.evaluate(() =>
    [...document.querySelectorAll('.menu--settings [role="menuitemcheckbox"]')].map((b) => ({
      label: b.textContent?.trim().replace(/\s+/g, ' ') ?? '',
      checked: b.getAttribute('aria-checked'),
    })),
  );
  check('the settings show the Inbox click switch', toggles.length >= 3, JSON.stringify(toggles.length));
  const inboxSwitch = toggles.find((t) => /клик|click/i.test(t.label) && /вкладк|tab/i.test(t.label));
  check('the switch is on by default', inboxSwitch?.checked === 'true', JSON.stringify(inboxSwitch));
  await panel.screenshot({ path: '/tmp/e2e-menus.png' });

  const errors = [];
  panel.on('pageerror', (error) => errors.push(String(error)));
  check('no page errors in panel', errors.length === 0, errors.join('; '));
} finally {
  await browser.close();
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
