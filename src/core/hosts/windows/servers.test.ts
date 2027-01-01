import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fakeWindows, hasPowerShell, windowsName, type FakeWindows } from './testing';

describe.runIf(hasPowerShell)('the servers of a Windows host', { timeout: 120_000 }, () => {
  let host: FakeWindows;
  let at: string;
  const servers = () => {
    const { native } = host.driver;
    if (!native) throw new Error('no native work');
    return native.servers;
  };
  beforeAll(async () => {
    host = await fakeWindows('powershell', { env: { HTTPS_PROXY: 'http://proxy', OTHER: 'x' } });
    at = join(host.home, '.koda', 'servers');
  }, 120_000);
  afterAll(() => host?.close());

  it('L15 §5.15: makes the folders that are missing, and enters no link', async () => {
    const [data, temp] = [join(at, 'data', 'one'), join(at, 'tmp', 'one')];
    for (let n = 0; n < 2; n++) await servers().own([data, temp].map(windowsName));
    expect(existsSync(data) && existsSync(temp)).toBe(true);
    symlinkSync(data, join(at, 'away'));
    await expect(servers().own([windowsName(join(at, 'away'))])).rejects.toMatchObject({
      code: 'host.unreachable',
    });
  });

  it('L15 §5.15: takes away what is left of one server, with and without an owner', async () => {
    const all = join(at, 'pkgs');
    const [old, owned, other] = ['a@1/mcp_1-x', '@o/b@1/mcp_1-y', 'a@1/mcp_2-x'];
    for (const name of [old, owned, other]) mkdirSync(join(all, name, 'in'), { recursive: true });
    await servers().drop(windowsName(all), 'mcp_1');
    expect([old, owned, other].map((name) => existsSync(join(all, name)))).toEqual([
      false,
      false,
      true,
    ]);
    await servers().drop(windowsName(join(all, 'none')), 'mcp_1');
  });

  it('L15 AC 33: a changed file, a new one and a link are another number', async () => {
    const path = join(at, 'tree');
    mkdirSync(join(path, 'empty'), { recursive: true });
    writeFileSync(join(path, "it's [1].js"), 'one');
    const look = () => servers().digest(windowsName(path));
    const seen = [await look()];
    expect(await look()).toBe(seen[0]);
    for (const change of [
      () => writeFileSync(join(path, "it's [1].js"), 'two'),
      () => writeFileSync(join(path, 'empty', 'new'), ''),
      () => symlinkSync('/etc', join(path, 'link')),
    ]) {
      change();
      const now = await look();
      expect(seen).not.toContain(now);
      seen.push(now);
    }
    await expect(servers().digest(windowsName(join(path, 'none')))).rejects.toThrow();
  });

  it('L24b §5.30: a program gets a variable of the connection only by its name', async () => {
    const run = async (keep?: string[]) => {
      const channel = await host.driver.run(
        {
          ...{ argv: [windowsName('/usr/bin/env')], cwd: windowsName(host.home), env: {} },
          ...(keep ? { keep } : {}),
        },
        { class: 'short' },
      );
      channel.stderr.resume();
      const said = await text(channel.stdout);
      await channel.exited;
      return said;
    };
    expect(await run()).not.toContain('PROXY');
    const said = await run(['HTTPS_PROXY']);
    expect(said).toContain('HTTPS_PROXY=http://proxy');
    expect(said).not.toContain('OTHER=');
  });
});
