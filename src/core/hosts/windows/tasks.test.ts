import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { removeBootScript } from '../install/boot';
import { dropOneShots } from './scheduler';
import { COMMON } from './shell';
import { FAKE_SCHEDULER, fakeWindows, hasPowerShell } from './testing';
import { LEAVE } from './tier2/job';

const NAMESPACE = '01J00000000000000000000000';
const OTHER = '01J00000000000000000000001';

/** The one-shot tasks of tier 2 on a scheduler of folders and files (L24b §5.30). */
describe.skipIf(!hasPowerShell)('the tasks that start a command', () => {
  let user: string;
  beforeEach(() => {
    user = mkdtempSync(join(tmpdir(), 'koda-tasks-'));
  });
  afterEach(() => rmSync(user, { recursive: true, force: true }));
  const names = (folder: string) =>
    existsSync(join(user, folder)) ? readdirSync(join(user, folder)).sort() : null;
  function run(work: string): string {
    const text = (COMMON + LEAVE)
      .replace(/function Scheduler .*\n/, () => FAKE_SCHEDULER)
      .replace(/function Who-Am-I .*/, "function Who-Am-I { 'PC\\ana' }");
    const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', text + work];
    const env = { ...process.env, USERPROFILE: user };
    const { status, stdout, stderr } = spawnSync('pwsh', args, { encoding: 'utf8', env });
    expect({ status, stderr }).toEqual({ status: 0, stderr: '' });
    return stdout.trim();
  }
  const begin = (job: string) => `$null=By-Task 'koda-${job}' 'a line'\n`;

  it('R5443: are in the folder of Koda, which goes with the last one', () => {
    const [one, two] = [`${NAMESPACE}-prc_1`, `${NAMESPACE}-prc_2`];
    expect(run(`${begin(one)}Is-Gone 0 'koda-${one}'`)).toBe('False');
    expect(names('tasks')).toEqual([`koda-${one}`]);
    expect(names('top-tasks')).toEqual([]);
    run(`${begin(two)}End-Task 'koda-${one}'`);
    expect(names('tasks')).toEqual([`koda-${two}`]);
    run(`End-Task 'koda-${two}'`);
    expect(names('tasks')).toBeNull();
  }, 60_000);

  it('R5443: are beside it where the folder belongs to somebody else', () => {
    writeFileSync(join(user, 'no-koda'), '');
    const job = `${NAMESPACE}-prc_1`;
    expect(run(`${begin(job)}Is-Gone 0 'koda-${job}'`)).toBe('False');
    expect(names('top-tasks')).toEqual([`koda-${job}`]);
    run(`End-Task 'koda-${job}'`);
    expect(names('top-tasks')).toEqual([]);
  }, 60_000);

  it('R5443: go with a script that comes later, and only those of this desktop', () => {
    const stays = [`core-${NAMESPACE}`, `koda-${OTHER}-prc_1`];
    mkdirSync(join(user, 'tasks'));
    mkdirSync(join(user, 'top-tasks'));
    for (const name of [...stays, `koda-${NAMESPACE}-prc_1`, `koda-${NAMESPACE}-probe-1`])
      writeFileSync(join(user, 'tasks', name), '8|2|||');
    writeFileSync(join(user, 'top-tasks', `koda-${NAMESPACE}-prc_2`), '');
    run(dropOneShots(NAMESPACE));
    expect(names('tasks')).toEqual(stays);
    expect(names('top-tasks')).toEqual([]);
  }, 60_000);

  it('R5443: go with the next connection, and when Koda leaves the host', async () => {
    const host = await fakeWindows('powershell');
    try {
      const left = join(host.home, 'tasks', `koda-${host.driver.namespace}-prc_1`);
      const lose = () => {
        mkdirSync(join(host.home, 'tasks'), { recursive: true });
        writeFileSync(left, '');
      };
      lose();
      await host.open();
      expect(existsSync(left)).toBe(false);
      expect(removeBootScript(true, host.driver.namespace)).toContain(
        dropOneShots(host.driver.namespace),
      );
    } finally {
      await host.close();
    }
  }, 120_000);
});
