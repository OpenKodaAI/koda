import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bootManager } from '../../../../../test/fixtures/boot-manager';
import { fakeBuilds, folderHost, smallBundle } from '../../../../../test/fixtures/folder-host';
import { createIdGenerator, FakeClock } from '../../../kernel';
import { fakeWindows, hasPowerShell } from '../../windows/testing';
import { createHostInstaller } from '../installer';
import { STARTED } from '../shell';
import type { InstallHost } from '../ports';
import {
  adminCommand,
  adminUndo,
  bootPlan,
  SIGN,
  taskArguments,
  unitOf,
  type BootPlace,
} from './plan';

/** What starts the Core of a host with the host (L24b §5.33.5). */

const NS = 'ABCDEFGHJKMNPQRSTVWXYZ2345';
const OTHER = 'ZZCDEFGHJKMNPQRSTVWXYZ2345';
const signal = new AbortController().signal;
const installer = createHostInstaller({
  builds: fakeBuilds(smallBundle()),
  ids: createIdGenerator(new FakeClock()),
});
const place = (home: string, more: Partial<BootPlace> = {}): BootPlace => ({
  ...{ os: 'linux', home, namespace: NS, path: "/opt/it's/bin:/usr/bin:/bin", loopback: false },
  ...more,
});
const refused = (os: string, step: string) => ({
  code: 'host.boot_service_failed',
  messageRef: { params: { os, step } },
});

describe.skipIf(process.platform === 'win32')('the boot service of a POSIX host', () => {
  let home: string;
  let host: InstallHost;
  const at = (...path: string[]) => join(home, ...path);
  const own = (...path: string[]) => at('.koda', 'n', NS, ...path);
  const unit = (namespace = NS) => at('.config/systemd/user', unitOf(namespace));
  let asked: () => string[];
  const hostOf = (namespace: string) =>
    folderHost({ home, namespace, path: `${at('programs')}:/usr/bin:/bin` });

  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), "koda boot's $5 ")));
    mkdirSync(at('programs'));
    asked = bootManager(at('programs'), home);
    for (const name of [NS, OTHER]) mkdirSync(at('.koda/n', name, 'run'), { recursive: true });
    host = hostOf(NS);
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it('writes exactly what the person saw, and says when it starts', async () => {
    const plan = bootPlan(place(home));
    await expect(installer.installBoot(host, place(home), signal)).resolves.toMatchObject({
      startsAt: 'boot',
      user: expect.any(String),
    });
    expect(plan?.files).toHaveLength(2);
    for (const { path, text } of plan?.files ?? []) {
      expect(readFileSync(path, 'utf8')).toBe(text);
      expect(statSync(path).mode & 0o077).toBe(0);
    }
    const did = asked().filter((line) => !/show-/.test(line));
    expect(did).toEqual([
      'systemctl --user daemon-reload',
      `systemctl --user enable ${unitOf(NS)}`,
      'loginctl enable-linger',
    ]);
    expect(plan?.commands).toEqual(did);
    // The Core that runs keeps its data folder: nothing is started now.
    expect(asked().join()).not.toMatch(/ start| --now| restart/);
  });

  it('starts the version that is recorded, with the search path of the user, and never a second one', async () => {
    await installer.installBoot(host, place(home, { loopback: true }), signal);
    const start = () => spawnSync('/bin/sh', [own('boot')], { env: { PATH: '/usr/bin:/bin' } });
    // Koda is gone, or was never whole: there is nothing to start, and that is no failure.
    expect(start().status).toBe(0);
    for (const version of ['1.2.3', '1.3.0']) {
      mkdirSync(at('.koda/core', version, 'bin'), { recursive: true });
      const program = at('.koda/core', version, 'bin/koda-core');
      writeFileSync(
        program,
        `#!/bin/sh\nprintf '%s\\n' ${version} "$PATH" "$@" > '${at('ran').replaceAll("'", "'\\''")}'\n`,
      );
      chmodSync(program, 0o755);
    }
    const ran = () => readFileSync(at('ran'), 'utf8').trim().split('\n');
    writeFileSync(own('core-version'), '1.2.3\n');
    expect(start().status).toBe(0);
    expect(ran()).toEqual([
      ...['1.2.3', "/opt/it's/bin:/usr/bin:/bin", 'serve', '--data-dir', own('data')],
      ...['--socket', own('run/core.sock'), '--loopback'],
    ]);
    // An update changes that name and nothing else.
    writeFileSync(own('core-version'), '1.3.0 1.2.3\n');
    start();
    expect(ran()[0]).toBe('1.3.0');
    rmSync(at('ran'));
    const asked = spawnSync('/bin/sh', ['-c', `${STARTED}started ${process.pid}`]);
    const began = asked.stdout.toString().trim();
    expect(began).toMatch(/^\d+$/);
    writeFileSync(own('run/core.pid'), `${process.pid} ${began}\n`);
    expect(start().status).toBe(0);
    expect(existsSync(at('ran'))).toBe(false);
    writeFileSync(own('run/core.pid'), `${process.pid} 1\n`);
    start();
    expect(existsSync(at('ran'))).toBe(true);
  });

  it('says when only a login starts it, and what an administrator can do', async () => {
    writeFileSync(at('no-linger'), '');
    const { startsAt, user } = await installer.installBoot(host, place(home), signal);
    expect(startsAt).toBe('login');
    expect(adminCommand(place(home), user)).toBe(`sudo loginctl enable-linger '${user}'`);
    expect(existsSync(at('.koda/linger'))).toBe(false);
  });

  it('names the step that failed', async () => {
    writeFileSync(at('no-enable'), '');
    await expect(installer.installBoot(host, place(home), signal)).rejects.toMatchObject(
      refused('linux', 'not_enabled'),
    );
    writeFileSync(at('no-bus'), '');
    await expect(installer.installBoot(host, place(home), signal)).rejects.toMatchObject(
      refused('linux', 'no_manager'),
    );
    rmSync(own(), { recursive: true });
    await expect(installer.installBoot(host, place(home), signal)).rejects.toMatchObject(
      refused('linux', 'missing'),
    );
    await expect(
      installer.installBoot(host, place(home, { os: 'freebsd' }), signal),
    ).rejects.toMatchObject(refused('freebsd', 'unsupported'));
  });

  it('never touches a service that is not ours', async () => {
    mkdirSync(dirname(unit()), { recursive: true });
    writeFileSync(unit(), '[Unit]\nDescription=Mine\n');
    await expect(installer.installBoot(host, place(home), signal)).rejects.toMatchObject(
      refused('linux', 'not_ours'),
    );
    expect(existsSync(own('boot'))).toBe(false);
    await expect(installer.removeBoot(host, signal)).rejects.toMatchObject({
      code: 'host.install_failed',
    });
    expect(readFileSync(unit(), 'utf8')).toContain('Mine');
    // A link with our name leads to a file of the user.
    rmSync(unit());
    writeFileSync(at('mine'), SIGN);
    symlinkSync(at('mine'), unit());
    await expect(installer.installBoot(host, place(home), signal)).rejects.toMatchObject(
      refused('linux', 'not_ours'),
    );
    await expect(installer.removeBoot(host, signal)).rejects.toMatchObject({
      code: 'host.install_failed',
    });
    expect(readFileSync(at('mine'), 'utf8')).toBe(SIGN);
  });

  it('takes back everything it began, and leaves the one of another desktop', async () => {
    await installer.installBoot(host, place(home), signal);
    const other = hostOf(OTHER);
    await installer.installBoot(other, place(home, { namespace: OTHER }), signal);
    await installer.removeBoot(host, signal);
    expect(existsSync(unit())).toBe(false);
    expect(existsSync(own('boot'))).toBe(false);
    expect(existsSync(unit(OTHER))).toBe(true);
    expect(existsSync(at('lingers'))).toBe(true);
    await installer.removeBoot(other, signal);
    expect(existsSync(at('lingers'))).toBe(false);
    expect(existsSync(at('.koda/linger'))).toBe(false);
    expect(asked()).toContain(`systemctl --user disable ${unitOf(NS)}`);
    // Again, and where it never was.
    await installer.removeBoot(host, signal);
  });

  it('leaves a lingering that the user already had', async () => {
    writeFileSync(at('lingers'), '');
    await installer.installBoot(host, place(home), signal);
    await installer.removeBoot(host, signal);
    expect(existsSync(at('lingers'))).toBe(true);
    expect(asked().join()).not.toMatch(/able-linger/);
  });

  it('writes the launch agent of a Mac, and removes it', async () => {
    const mac = place(home, { os: 'darwin' });
    const agent = at('Library/LaunchAgents', `dev.koda.core.${NS}.plist`);
    await expect(installer.installBoot(host, mac, signal)).resolves.toMatchObject({
      startsAt: 'login',
    });
    expect(readFileSync(agent, 'utf8')).toBe(bootPlan(mac)?.files[1]?.text);
    await installer.removeBoot(host, signal);
    expect(existsSync(agent)).toBe(false);
    expect(existsSync(own('boot'))).toBe(false);
  });
});

describe('the texts of the boot service', () => {
  const home = '/home/Ana & "Bo" $HOME %h';

  it('keeps every sign of a folder in the unit of systemd', () => {
    const [script, unit] = bootPlan(place(home))?.files ?? [];
    expect(unit?.path).toBe(`${home}/.config/systemd/user/koda-core-${NS}.service`);
    expect(unit?.text).toContain(
      `ExecStart=/bin/sh "/home/Ana & \\"Bo\\" $$HOME %%h/.koda/n/${NS}/boot"\n`,
    );
    expect(unit?.text).toContain('Restart=on-failure\n');
    expect(unit?.text).toContain('WantedBy=default.target\n');
    expect(script?.text).not.toContain('--loopback');
  });

  it('starts at the login of a Mac, again after a failure, and not when Koda is gone', () => {
    const [, agent] = bootPlan(place(home, { os: 'darwin' }))?.files ?? [];
    expect(agent?.path).toBe(`${home}/Library/LaunchAgents/dev.koda.core.${NS}.plist`);
    const text = agent?.text ?? '';
    expect(text).toContain(`<string>/home/Ana &amp; "Bo" $HOME %h/.koda/n/${NS}/boot</string>`);
    expect(text).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(text).toMatch(/<key>SuccessfulExit<\/key>\s*<false\/>/);
    expect(text).toContain('[ ! -f "$0" ] || exec /bin/sh "$0"');
    const admin = adminCommand(place('/Users/ana', { os: 'darwin' }), "an'a");
    expect(admin).toContain(`/Library/LaunchDaemons/dev.koda.core.${NS}.plist`);
    expect(admin).toContain(`-insert UserName -string 'an'\\''a'`);
  });

  it('R5434: gives the line that takes back what an administrator did, on every system', () => {
    const undo = (os: string) => adminUndo({ os, namespace: NS }, "an'a");
    expect(undo('linux')).toBe(`sudo loginctl disable-linger 'an'\\''a'`);
    expect(undo('darwin')).toBe(
      `sudo launchctl bootout system/dev.koda.core.${NS}; ` +
        `sudo rm -f /Library/LaunchDaemons/dev.koda.core.${NS}.plist`,
    );
    expect(undo('windows')).toBe(
      `Unregister-ScheduledTask -TaskPath \\Koda\\ -TaskName core-${NS} -Confirm:$false`,
    );
    expect(undo('freebsd')).toBeNull();
  });

  it('names the task of a Windows host, and gives an administrator the command for its start', () => {
    const windows = place('C:\\Users\\Ana B', { os: 'windows', path: null, loopback: true });
    const plan = bootPlan(windows);
    expect(plan?.files).toMatchObject([{ path: `C:\\Users\\Ana B\\.koda\\n\\${NS}\\boot.ps1` }]);
    expect(plan?.commands[0]).toContain(`-TaskPath \\Koda\\ -TaskName core-${NS}`);
    expect(plan?.commands[0]).toContain(taskArguments(plan?.files[0]?.path ?? ''));
    expect(adminCommand(windows, "PC\\an'a")).toBe(
      `Set-ScheduledTask -TaskPath \\Koda\\ -TaskName core-${NS} -Trigger (New-ScheduledTaskTrigger -AtStartup) ` +
        "-Principal (New-ScheduledTaskPrincipal -UserId 'PC\\an''a' -LogonType S4U)",
    );
    expect(bootPlan(place(home, { os: 'freebsd' }))).toBeUndefined();
  });
});

describe.runIf(hasPowerShell)('the scheduled task of a Windows host', { timeout: 120_000 }, () => {
  it('starts with the host when it may, else at the login, and goes away again', async () => {
    const there = await fakeWindows('powershell');
    try {
      const { namespace } = there.driver;
      const host: InstallHost = { ...there.driver, target: 'win32-x64' };
      const windows = place('C:\\Users\\ana', { os: 'windows', namespace, path: null });
      const task = join(there.home, 'tasks', `core-${namespace}`);
      const script = join(there.home, '.koda/n', namespace, 'boot.ps1');
      // Its driver made the folder. Without one there is no Koda to start.
      rmSync(dirname(script), { recursive: true });
      await expect(installer.installBoot(host, windows, signal)).rejects.toMatchObject(
        refused('windows', 'missing'),
      );
      mkdirSync(dirname(script), { recursive: true });
      writeFileSync(join(there.home, 'no-s4u'), '');
      await expect(installer.installBoot(host, windows, signal)).resolves.toEqual({
        ...{ startsAt: 'login', user: 'PC\\ana' },
      });
      const plan = bootPlan(windows);
      // The stand-in asks for the start of a process in its own words, in every text that it gets.
      const text = plan?.files[0]?.text.replace('Micros $child.StartTime', 'Started $child.Id');
      expect(readFileSync(script, 'utf8')).toBe(text);
      expect(readFileSync(task, 'utf8')).toBe(
        `9|3|PC\\ana|PT0S|${taskArguments(plan?.files[0]?.path ?? '')}`,
      );
      rmSync(join(there.home, 'no-s4u'));
      await expect(installer.installBoot(host, windows, signal)).resolves.toMatchObject({
        startsAt: 'boot',
      });
      expect(readFileSync(task, 'utf8')).toMatch(/^8\|2\|PC\\ana\|/);
      // One of an administrator stays, also for a user who could not make it.
      writeFileSync(join(there.home, 'no-s4u'), '');
      await expect(installer.installBoot(host, windows, signal)).resolves.toMatchObject({
        startsAt: 'boot',
      });
      expect(readFileSync(task, 'utf8')).toMatch(/^8\|/);
      await installer.removeBoot(host, signal);
      expect(existsSync(dirname(task))).toBe(false);
      expect(existsSync(script)).toBe(false);
      await installer.removeBoot(host, signal);
      writeFileSync(script, '# mine');
      await expect(installer.installBoot(host, windows, signal)).rejects.toMatchObject(
        refused('windows', 'not_ours'),
      );
    } finally {
      await there.close();
    }
  });
});
