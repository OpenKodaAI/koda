import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLOSE, framed } from './frames';
import {
  fakeWindows,
  hasPowerShell,
  hasWine,
  ownName,
  windowsName,
  type FakeWindows,
} from './testing';

const ID = 'prc_01J00000000000000000000000';

describe.each([
  { tier: 'powershell', there: hasPowerShell },
  { tier: 'winsup', there: hasWine },
] as const)('an agent CLI on a Windows host with $tier', ({ tier, there }) => {
  let host: FakeWindows;
  beforeAll(async () => {
    if (there) host = await fakeWindows(tier);
  }, 120_000);
  afterAll(() => host?.close());

  it.runIf(there)(
    'L24b §5.31: has the helper on tier 1 only, and the card says so',
    { timeout: 120_000 },
    async () => {
      const hook = await host.driver.hook();
      if (tier === 'winsup') expect(hook).toMatch(/\\\.koda\\bin\\[0-9a-f]{64}\\koda-hook\.exe$/);
      else expect(hook).toBeUndefined();
      const { windows } = await host.driver.traits();
      expect(windows).toMatchObject({ driver: tier, cliHelper: tier === 'winsup' });
      expect(await host.driver.hook()).toBe(hook);
    },
  );

  it.runIf(there)(
    'L24b §5.31 item 2: its files are there before it starts, and go with it',
    { timeout: 120_000 },
    async () => {
      const { programs, home } = host.driver;
      const { folder, socketPath } = await programs.open(ID);
      expect(socketPath).toBeNull();
      const [namespace] = folder.split('\\run\\').map((part) => part.split('\\').at(-1));
      expect(folder).toBe(`${home}\\.koda\\n\\${namespace}\\run\\rts\\${ID}`);
      // The name of a program is used once.
      await expect(programs.open(ID)).rejects.toMatchObject({ code: 'host.unreachable' });

      const file = `${folder}\\token`;
      const command = {
        argv:
          tier === 'winsup'
            ? ['C:\\windows\\system32\\cmd.exe', '/d', '/c', 'type', file]
            : [windowsName('/bin/cat'), ownName(file)],
        cwd: home,
        env: {},
      };
      for (const name of ['..\\x', 'a/b', 'a:b', ''])
        await expect(
          host.driver.pipes(ID, { ...command, files: [{ name, body: 'x' }] }),
          name,
        ).rejects.toThrow();
      const body = 'one of the files';
      const pipes = await host.driver.pipes(ID, { ...command, files: [{ name: 'token', body }] });
      const said = text(pipes.stdout);
      pipes.stderr.resume();
      pipes.stdin.write(framed(Buffer.from('')) + CLOSE);
      expect(await pipes.exited).toMatchObject({ code: 0 });
      expect((await said).trim()).toBe(body);
      await expect
        .poll(() => existsSync(ownName(folder)), { timeout: 20_000, interval: 100 })
        .toBe(false);
      // Nobody reads the files out of what a command was asked with.
      expect(JSON.stringify(host.ran)).not.toContain(body);
    },
  );

  it.runIf(there)('takes away what a lost link left', { timeout: 120_000 }, async () => {
    const { folder } = await host.driver.programs.open(ID);
    writeFileSync(join(ownName(folder), 'token'), 'x');
    await host.open();
    expect(existsSync(ownName(folder))).toBe(false);
  });

  it.runIf(there)(
    'finds a program by the search path and by its places, and keeps the folders of logins',
    { timeout: 120_000 },
    async () => {
      const { native, home } = host.driver;
      const npm = join(host.home, 'AppData', 'Roaming', 'npm');
      mkdirSync(npm);
      writeFileSync(join(npm, 'claude.cmd'), '');
      const places = ['relative', '\\\\server\\share', '%APPDATA%\\npm'];
      expect(await native?.find(['claude.exe', 'claude.cmd'], places)).toBe(
        `${home}\\AppData\\Roaming\\npm\\claude.cmd`,
      );
      writeFileSync(join(host.home, 'claude.exe'), '');
      expect(await native?.find(['claude.exe', 'claude.cmd'], [...places, '%USERPROFILE%'])).toBe(
        `${home}\\claude.exe`,
      );
      expect(await native?.find(['taskkill.exe'], [])).toBe(
        windowsName(join(host.home, '..', 'bin', 'taskkill.exe')),
      );
      expect(await native?.find(['none.exe'], places)).toBeNull();

      const logins = `${home}\\.koda\\logins`;
      await native?.sweep(logins, []);
      for (const name of ['crd_a', 'crd_b']) await native?.folder(`${logins}\\${name}`);
      await expect(native?.folder(`${logins}\\crd_a`)).rejects.toThrow();
      writeFileSync(join(ownName(logins), 'crd_b', 'login'), 'mine');
      await native?.sweep(logins, ['crd_b']);
      expect(existsSync(join(ownName(logins), 'crd_a'))).toBe(false);
      expect(readFileSync(join(ownName(logins), 'crd_b', 'login'), 'utf8')).toBe('mine');
      await native?.erase(`${logins}\\crd_b`);
      expect(existsSync(join(ownName(logins), 'crd_b'))).toBe(false);
    },
  );
});
