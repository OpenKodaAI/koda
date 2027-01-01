import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { tempDir } from '../../kernel/testing';
import { desktopFixture } from './m4-fixture';
import { runS1 } from './m11-s1-fixture';

/** The same script, clock and ids say the same thing twice (L28 §5.2). */

describe('two runs of S1', () => {
  const folder = tempDir('koda-twice-');
  afterAll(() => folder.cleanup());
  // The prompt and the question name the folder of the agent, so both runs have the same home.
  const desktop = desktopFixture(
    () => startFakeProviderServer([...defaultRoutes]),
    ...[undefined, undefined, undefined],
    () => ({ home: join(folder.path, 'home') }),
  );
  let first = '';

  /** Each row as SQLite keeps it, one after the other. */
  async function log(): Promise<string> {
    const t = await desktop();
    await runS1(t);
    const rows = t.db.prepare('select * from session_events order by session_id, seq').all();
    return rows.map((row) => JSON.stringify(row)).join('\n');
  }

  it('writes the log of a whole run', async () => {
    first = await log();
    for (const type of ['turn.context', 'message.block_closed', 'message.completed'])
      expect(first).toContain(`"type":"${type}"`);
    expect(first.split('\n').length).toBeGreaterThan(15);
  });

  it('L28 AC 6: two runs of S1 have the same session_events, byte for byte', async () => {
    expect(first).not.toBe('');
    expect(await log()).toBe(first);
  });
});
