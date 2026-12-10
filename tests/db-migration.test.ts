/**
 * Schema upgrades on a profile that already has data.
 *
 * A migration is the one piece of code that runs against a real user's database
 * exactly once and cannot be retried by hand, so each step is exercised the way
 * it actually happens: a database is created at the older version, filled, then
 * opened by the current code and inspected afterwards.
 */
import Dexie from 'dexie';
import { beforeEach, describe, expect, it } from 'vitest';
import { StructuredTabsDb } from '@/lib/db';

const NAME = 'structuredtabs';

/** Builds a version-3 database, the shape that is in the wild today. */
async function seedLegacy(rows: Record<string, unknown>[]): Promise<void> {
  const legacy = new Dexie(NAME);
  legacy.version(3).stores({ jiraConnections: 'id' });
  await legacy.open();
  await legacy.table('jiraConnections').bulkPut(rows);
  legacy.close();
}

beforeEach(async () => {
  await Dexie.delete(NAME);
});

describe('version 4', () => {
  /*
   * The password mode is gone from the interface, so a stored password is a
   * credential nothing reads and everything keeps. Leaving it in the profile
   * would mean the field survives every future upgrade.
   */
  it('erases the password fields a profile still carries', async () => {
    await seedLegacy([
      {
        id: 'legacy',
        baseUrl: 'https://jira.example.com',
        authMode: 'basic',
        basicUser: 'аня',
        basicSecret: 'п@роль',
      },
    ]);

    const db = new StructuredTabsDb();
    await db.open();
    const row = (await db.jiraConnections.get('legacy')) as unknown as Record<string, unknown>;
    db.close();

    expect(row).toBeDefined();
    expect(row).not.toHaveProperty('basicUser');
    expect(row).not.toHaveProperty('basicSecret');
    expect(row.baseUrl).toBe('https://jira.example.com');
  });

  /*
   * The mode itself has to move too. `basic` is no longer a value the client
   * understands, so a connection left in it would build no header at all and
   * report a bare 401 for a server that works. The browser session is the mode
   * such an install normally uses, and it is the one that needs no secret.
   */
  it('moves a password connection to the browser session', async () => {
    await seedLegacy([
      { id: 'legacy', baseUrl: 'https://jira.example.com', authMode: 'basic', basicUser: 'a' },
    ]);

    const db = new StructuredTabsDb();
    await db.open();
    const row = await db.jiraConnections.get('legacy');
    db.close();

    expect(row?.authMode).toBe('session');
  });

  it('leaves a token connection exactly as it was', async () => {
    await seedLegacy([
      { id: 'pat', baseUrl: 'https://jira.example.com', authMode: 'pat', pat: 'secret-token' },
    ]);

    const db = new StructuredTabsDb();
    await db.open();
    const row = await db.jiraConnections.get('pat');
    db.close();

    expect(row).toEqual({
      id: 'pat',
      baseUrl: 'https://jira.example.com',
      authMode: 'pat',
      pat: 'secret-token',
    });
  });
});

describe('the current schema', () => {
  it('opens a fresh profile at the newest version', async () => {
    const db = new StructuredTabsDb();
    await db.open();
    const version = db.verno;
    db.close();
    expect(version).toBe(4);
  });
});
