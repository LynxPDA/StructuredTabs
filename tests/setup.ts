import 'fake-indexeddb/auto';
import { setLanguage } from '@/lib/i18n';

/*
 * Pin the interface language for every test.
 *
 * `getLanguage()` falls back to `navigator.language` until something calls
 * `setLanguage`, so a test that asserts on a message reads whatever the machine
 * happens to use. That made the suite pass on a Russian laptop and fail on a CI
 * runner, which runs in English: fourteen assertions looked for "Работа" and got
 * "Work".
 *
 * `setLanguage` is used rather than stubbing `navigator.language`, because it
 * fixes the answer itself. Overriding the locale would only cover tests that do
 * not stub `navigator` for their own reasons, and replacing the whole object was
 * tried: it broke `browser-api.ts`, which reads `navigator.userAgent` to tell
 * Firefox from Chromium. `detectLanguage` still gets its own tests, with the
 * locale stubbed per test in `tests/i18n.test.ts`.
 */
setLanguage('ru');
