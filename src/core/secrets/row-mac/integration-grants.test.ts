import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import type { Secrets } from '../create-secrets';
import {
  boot,
  eventsNamed,
  insertAgent,
  seedBootFacts,
  setUp,
  signedWrite,
  unlock,
} from './test-harness';

let t: MigratedTestDb;
let secrets: Secrets;
const agent = 'agt_one';
const other = 'agt_two';
const table = 'integration_grants';
const key = JSON.stringify(['linear', agent]);
const elevated = { access: 'write', ask_first: 0, reply_in_place: 1 };
const denied = { access: 'off', ask_first: 1, reply_in_place: 0 };
beforeEach(async () => {
  t = migratedTestDb();
  seedBootFacts(t.db);
  insertAgent(t.db, agent);
  insertAgent(t.db, other);
  secrets = await boot(t);
  await setUp(secrets);
});
afterEach(() => {
  secrets?.close();
  t.close();
});

async function sign() {
  await signedWrite(secrets, t.db, table, { grant_key: key, ...elevated }, (conn, mac) => {
    conn
      .prepare(
        "INSERT INTO integration_grants(integration_id,agent_id,access,ask_first,reply_in_place,mac,updated_at) VALUES('linear',?,'write',0,1,?,1)",
      )
      .run(agent, mac);
  });
}
async function restart() {
  secrets.close();
  secrets = await boot(t);
  await unlock(secrets);
  return t.db.conn
    .prepare('SELECT grant_key,access,ask_first,reply_in_place FROM integration_grants')
    .get();
}

describe('L03 §5.14 and L16 §2.2 compound integration grants', () => {
  it('preserves an authentic grant through restart and rejects the signature on a different agent', async () => {
    await sign();
    expect(await restart()).toEqual({ grant_key: key, ...elevated });
    t.db.conn.prepare('UPDATE integration_grants SET agent_id=?').run(other);
    expect(await restart()).toEqual({ grant_key: JSON.stringify(['linear', other]), ...denied });
    expect(eventsNamed(t.db, 'row_mac.invalid').length).toBeGreaterThan(0);
  });
  it('binds the integration and prevents writing a forged key', async () => {
    await sign();
    expect(() => t.db.conn.prepare('UPDATE integration_grants SET grant_key=?').run(key)).toThrow();
    t.db.conn.prepare("UPDATE integration_grants SET integration_id='github'").run();
    expect(await restart()).toEqual({ grant_key: JSON.stringify(['github', agent]), ...denied });
  });
  it('narrows every field in the right direction while locked', () => {
    const entry = secrets.coveredRows.get(table);
    if (!entry) throw new Error('missing grant entry');
    for (const [field, low] of Object.entries(denied)) {
      const high = elevated[field as keyof typeof elevated];
      expect(entry.narrower(field, high, low), field).toBe(low);
      expect(entry.narrower(field, low, high), field).toBe(low);
    }
    expect(entry.sanitize(elevated).row).toMatchObject(denied);
  });
});
