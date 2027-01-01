import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { assertLedger, assertNoneListed, programsOf } from '../../../../test/invariants';
import { migratedTestDb } from '../../db/testing';
import { desktopFixture } from './m4-fixture';
import { runS1 } from './m11-s1-fixture';

/** The invariants that the fixtures ask for after each scenario (L28 §5.7) see what they are for. */

const root = resolve(import.meta.dirname, '../../../..');
const read = (file: string) => readFileSync(resolve(root, file), 'utf8').replaceAll('\r\n', '\n');
const JOBS = [
  ['.contract.ts', 'contract'],
  ['.test.ts', 'check'],
  ['.ssh.ts', 'ssh'],
  ['.ssh-win.ts', 'ssh-windows'],
] as const;

/** The files that a test is made of, as far as they are fixtures. */
function closure(file: string, found = new Set<string>()): Set<string> {
  if (found.has(file)) return found;
  found.add(file);
  for (const [, from = ''] of read(file).matchAll(/from '(\.{1,2}\/[^']+)'/g)) {
    const next = `${resolve(root, dirname(file), from)}.ts`.replaceAll('\\', '/');
    if (/\/test\/|\/compose\/|api\/testing\.ts$/.test(next) && existsSync(next))
      closure(next.slice(root.length + 1), found);
  }
  return found;
}

it('L28 AC 8, 9, 14: every scenario has its test, in the job of the table, with a fixture that asks for I1, I2 and I8', () => {
  const [, section = ''] = read('docs/spec/logic/L28-testing-quality.md').split('\n### 5.5 ');
  const planned = [...section.split('\n### ')[0]!.matchAll(/^\| (S\d+a?) +\|.*\|$/gm)];
  const rows = [
    ...section.matchAll(/^\| (S\d+a?) +\| `((?:src|test)\/[^`]+)` +\| `([a-z-]+)` +\|$/gm),
  ].map(([, id = '', file = '', job = '']) => ({ id, file, job }));
  expect(new Set(rows.map(({ id }) => id))).toEqual(new Set(planned.map(([, id]) => id)));
  expect(rows.length).toBeGreaterThan(19);
  for (const { id, file, job } of rows) {
    expect(JOBS.find(([end]) => file.endsWith(end))?.[1], file).toBe(job);
    const titles = [...read(file).matchAll(/\bit(?:\.\w+\([^)]*\))?\(\s*'([^'\n]+)'/g)];
    expect(
      titles.some(([, title = '']) => new RegExp(`\\b${id}[ab]?\\b`).test(title)),
      `${id} in a title of ${file}`,
    ).toBe(true);
    const asks = [...closure(file)].map(read).join('\n');
    for (const check of ['assertLedger', 'programsOf(', 'assertCanaryFree('])
      expect(asks.includes(check), `${check} for ${id} in ${file}`).toBe(true);
  }
});

it('L28 AC 8: a millionth of a dollar that no report has is an error', async () => {
  const t = await desktopFixture(() => startFakeProviderServer([...defaultRoutes]))();
  await runS1(t);
  await assertLedger(t.client, t.db);
  const row = t.db.prepare('select source, cost_micro as cost from usage_events where rowid = 1');
  const set = t.db.prepare(
    'update usage_events set source = @source, cost_micro = @cost where rowid = 1',
  );
  const before = row.get();
  set.run({ source: 'api', cost: 1 });
  await expect(assertLedger(t.client, t.db)).rejects.toThrow(/^L28 I1: the total is .*"billed":1/);
  // The fixture asks as well when this test ends.
  set.run(before);
});

it.skipIf(process.platform === 'win32')(
  'L28 AC 14: a program that outlives its scenario is an error, and one of before is none',
  async () => {
    const t = migratedTestDb();
    const sleeps = () => spawn('sleep', ['60'], { cwd: t.dir, stdio: 'ignore' });
    const old = sleeps();
    const ended = programsOf([t.dir], 100);
    try {
      await ended();
      const left = sleeps();
      try {
        await expect(ended()).rejects.toThrow(`L28 I8: still running: ${String(left.pid)} `);
      } finally {
        left.kill();
      }
      await expect
        .poll(() => ended().then(() => 'ended', String), { timeout: 5_000 })
        .toBe('ended');
    } finally {
      old.kill();
      t.close();
    }
  },
);

it('L28 AC 14: a program that the Core still lists after its end is an error', () => {
  const t = migratedTestDb();
  try {
    assertNoneListed(t.file);
    const db = new Database(t.file);
    db.prepare(
      `insert into processes (id, owner, pid, command_hash, boot_id, started_at)
       values ('prc_1', 'tool', 7, 'x', 'x', 0)`,
    ).run();
    db.close();
    expect(() => assertNoneListed(t.file)).toThrow(/^L28 I8: still listed: .*"pid":7/);
  } finally {
    t.close();
  }
});
