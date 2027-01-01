import { describe, expect, it } from 'vitest';
import { OWNER, pmsetTime } from './wake-mac';
import { createWakeTimers, type WakeSystem } from './wake';

const FIRST = '2030-03-10T06:59:00.000Z';
const SECOND = '2030-03-10T09:29:00.000Z';

/** The scheduler of a computer, with what other programs put there. No program is ever run. */
function fakeSystem(platform: NodeJS.Platform, others: string[] = []) {
  const calls: { file: string; args: readonly string[] }[] = [];
  const files: string[] = [];
  const state = { entries: [...others], allowed: true };

  function pmset(args: readonly string[]): string | undefined {
    const [verb, kind] = args;
    if (verb === '-g') {
      const lines = state.entries.map((entry, n) => ` [${n.toString()}]  wake at ${entry}`);
      return ['Repeating power events:', '  wake at 6:00AM weekdays only', ...lines, ''].join('\n');
    }
    if (!state.allowed) return undefined;
    if (kind === 'cancel') {
      const entry = `${args[3] ?? ''} by '${args[4] ?? ''}'`;
      state.entries = state.entries.filter((other) => other !== entry);
    } else state.entries.push(`${args[2] ?? ''} by '${args[3] ?? ''}'`);
    return '';
  }
  function schtasks(args: readonly string[]): string | undefined {
    if (args[0] === '/Query')
      return state.entries.map((entry) => `"${entry}","N/A","Ready"\r\n`).join('');
    if (!state.allowed) return undefined;
    const name = args[2] ?? '';
    state.entries = state.entries.filter((entry) => entry !== name);
    if (args[0] === '/Create') state.entries.push(name);
    return '';
  }

  const system: WakeSystem = {
    platform,
    systemRoot: 'C:\\Windows',
    run(file, args) {
      calls.push({ file, args });
      const stdout = platform === 'darwin' ? pmset(args) : schtasks(args);
      return Promise.resolve({ code: stdout === undefined ? 1 : 0, stdout: stdout ?? '' });
    },
    withFile(text, use) {
      files.push(text);
      return use('C:\\Temp\\koda-wake-1\\wake.xml');
    },
  };
  return { timers: createWakeTimers(system), calls, files, state };
}

describe('wake timers', () => {
  it('L01 AC 28: on macOS two calls leave one entry with the second time, and others keep theirs', async () => {
    const theirs = "03/11/2030 08:00:00 by 'com.apple.alarm.user-visible'";
    const { timers, calls, state } = fakeSystem('darwin', [theirs]);
    const mine = (at: string) => `${pmsetTime(new Date(at))} by '${OWNER}'`;
    expect(await timers.schedule(FIRST)).toEqual({ ok: true, method: 'pmset' });
    expect(state.entries).toEqual([theirs, mine(FIRST)]);
    expect(await timers.schedule(SECOND)).toEqual({ ok: true, method: 'pmset' });
    expect(state.entries).toEqual([theirs, mine(SECOND)]);
    expect(calls.map(({ args }) => args)).toEqual([
      ['schedule', 'wake', pmsetTime(new Date(FIRST)), OWNER],
      ['-g', 'sched'],
      ['schedule', 'wake', pmsetTime(new Date(SECOND)), OWNER],
      ['-g', 'sched'],
      ['schedule', 'cancel', 'wake', pmsetTime(new Date(FIRST)), OWNER],
    ]);
    expect(new Set(calls.map(({ file }) => file))).toEqual(new Set(['/usr/bin/pmset']));
    expect(await timers.cancelAll()).toEqual({ ok: true, removed: 1 });
    expect(state.entries).toEqual([theirs]);
    expect(await timers.cancelAll()).toEqual({ ok: true, removed: 0 });
  });

  it('L01 AC 28: entries of an earlier install go too, with a year of two digits and no quotes', async () => {
    const { timers, calls } = fakeSystem('darwin', [
      `03/09/30 07:00:00 by ${OWNER}`,
      `03/09/30 07:00:00 by ${OWNER}.other`,
    ]);
    expect(await timers.cancelAll()).toMatchObject({ removed: 1 });
    expect(calls.at(-1)?.args).toEqual([
      'schedule',
      'cancel',
      'wake',
      '03/09/2030 07:00:00',
      OWNER,
    ]);
  });

  it('L01 AC 28: on Windows one task in the folder of Koda, as the user, that only wakes', async () => {
    const theirs = '\\Microsoft\\Windows\\UpdateOrchestrator\\Reboot';
    const { timers, calls, files, state } = fakeSystem('win32', [theirs, '\\KodaOther\\Wake']);
    await timers.schedule(FIRST);
    expect(await timers.schedule(SECOND)).toEqual({ ok: true, method: 'task-scheduler' });
    expect(state.entries).toEqual([theirs, '\\KodaOther\\Wake', '\\Koda\\Wake']);
    expect(calls[0]).toEqual({
      file: 'C:\\Windows\\System32\\schtasks.exe',
      args: ['/Create', '/TN', '\\Koda\\Wake', '/XML', 'C:\\Temp\\koda-wake-1\\wake.xml', '/F'],
    });
    expect(files[1]).toContain(`<StartBoundary>${SECOND}</StartBoundary>`);
    expect(files[1]).toContain('<WakeToRun>true</WakeToRun>');
    expect(files[1]).toContain('<RunLevel>LeastPrivilege</RunLevel>');
    expect(files[1]).toContain('<Arguments>/d /c exit 0</Arguments>');
    state.entries.push('\\Koda\\Old', '\\Koda\\Old');
    expect(await timers.cancelAll()).toEqual({ ok: true, removed: 2 });
    expect(state.entries).toEqual([theirs, '\\KodaOther\\Wake']);
    expect(calls.at(-1)?.args).toEqual(['/Delete', '/TN', '\\Koda\\Old', '/F']);
  });

  it('two calls at once leave one entry', async () => {
    const { timers, state } = fakeSystem('darwin');
    await Promise.all([timers.schedule(FIRST), timers.schedule(SECOND)]);
    expect(state.entries).toEqual([`${pmsetTime(new Date(SECOND))} by '${OWNER}'`]);
  });

  it.each(['darwin', 'win32'] as const)(
    'a refusal on %s is an answer, not a prompt',
    async (on) => {
      const { timers, calls, state } = fakeSystem(on);
      await timers.schedule(FIRST);
      state.allowed = false;
      expect(await timers.schedule(SECOND)).toMatchObject({ ok: false, reason: 'permission' });
      expect(state.entries).toHaveLength(1);
      expect(await timers.cancel()).toEqual({ ok: false });
      expect(JSON.stringify(calls)).not.toMatch(/sudo|osascript|runas/i);
    },
  );

  it('Linux has no such timer, and runs nothing', async () => {
    const { timers, calls } = fakeSystem('linux');
    expect(await timers.schedule(FIRST)).toEqual({
      ok: false,
      method: 'none',
      reason: 'unsupported',
    });
    expect(await timers.cancel()).toEqual({ ok: true });
    expect(await timers.cancelAll()).toEqual({ ok: true, removed: 0 });
    expect(calls).toEqual([]);
  });
});
