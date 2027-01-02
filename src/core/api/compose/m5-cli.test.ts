import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi, onTestFinished } from 'vitest';
import { desktop, launchTestDb } from '../../../../test/fixtures/mcp-launch/testing';
import { buildForgeCli, createForgeCli, installFolders } from './m5-cli';

function fixture(folders: (home: string) => string[] = () => []) {
  const t = launchTestDb();
  const spawn = vi.spyOn(t.mcpSpawner, 'spawn');
  const cli = createForgeCli(
    t,
    t.mcpSpawner,
    { PATH: t.home, HOME: t.home, GH_TOKEN: 'fixture', NODE_OPTIONS: 'unsafe' },
    folders(t.home),
  );
  onTestFinished(async () => {
    await cli.close();
    t.close();
  });
  const install = (body: string, binary = 'gh') =>
    writeFile(join(t.home, binary), '#!/bin/sh\n' + body + '\n', { mode: 0o700 });
  return { ...t, ...cli, install, spawn };
}
it('L16 AC 11: refuses ambiguous host, binary, remote discovery and default test logins', async () => {
  const f = fixture();
  for (const host of [
    '--help',
    'a@b',
    'gitlab.com',
    'gitlab.com.',
    'github.com.',
    'git.hub/path',
    'host:0',
    'host:443',
    'host\n',
    '127.0.0.1#x',
    'GITHUB.COM',
    'host:99999',
  ]) {
    await expect(f.cliToken('gh', host)).rejects.toMatchObject({
      code: 'integrations.host_not_allowed',
    });
  }
  await expect(f.cliToken('other' as 'gh', 'github.com')).rejects.toMatchObject({
    code: 'integrations.host_not_allowed',
  });
  expect(await f.cliAvailable('gh', { kind: 'new' }, { ...desktop, principal: 'system' })).toBe(
    false,
  );
  const offline = buildForgeCli(f, { processes: { spawner: f.mcpSpawner } });
  expect(await offline.cliAvailable('gh', { kind: 'new' }, desktop)).toBe(false);
  await offline.close();
  expect(f.spawn).not.toHaveBeenCalled();
});

it.skipIf(process.platform === 'win32')(
  'L16 AC 11: only the exact local forge receives a login probe and no bearer persists',
  async () => {
    const f = fixture();
    expect(await f.cliAvailable('gh', { kind: 'new' }, desktop)).toBe(false);
    await f.install(
      'test "$*" = "auth token --hostname github.com" || exit 1\ntest -z "$GH_TOKEN$NODE_OPTIONS" || exit 2\necho first-fixture',
    );
    expect(await f.cliAvailable('gh', { kind: 'new' }, desktop)).toBe(true);
    await f.install('echo second-fixture');
    expect(await f.cliToken('gh', 'github.com')).toBe('second-fixture');
    await f.install(
      'test "$*" = "config get token --host forge.test:8443" || exit 1\necho third-fixture',
      'glab',
    );
    f.db.conn.exec(
      "INSERT INTO integration_accounts(id,integration_id,external_id,name,handle,auth_method,base_url,connected_at) VALUES('acc_x','gitlab','one','User','test','cli','https://forge.test:8443',0)",
    );
    const mode = { kind: 'reconnect', accountId: 'acc_x' } as const;
    expect(await f.cliAvailable('glab', mode, desktop)).toBe(true);
    expect(await f.cliAvailable('gh', mode, desktop)).toBe(false);
    expect(f.spawn).toHaveBeenCalledTimes(3);
    const rows = f.db.conn.prepare('select * from processes').all();
    expect(rows).toHaveLength(3);
    expect(f.db.conn.serialize().includes(Buffer.from('second-fixture'))).toBe(false);
  },
);

it.skipIf(process.platform === 'win32')(
  'L16 AC 11: rejects empty, excessive, multiline and failed output without diagnostics',
  async () => {
    const f = fixture();
    for (const command of [
      'echo',
      'echo fixture; echo other',
      'echo fixture >&2; exit 1',
      'printf "%20000s" fixture',
    ]) {
      await f.install(command);
      await expect(f.cliToken('gh', 'github.com')).rejects.toMatchObject({
        code: 'integrations.account_expired',
      });
    }
  },
);

it.skipIf(process.platform === 'win32')(
  'L16 AC 11: cancellation, deadline and shutdown wait for supervised exit',
  async () => {
    const f = fixture();
    await f.install('exec /bin/sleep 20');
    for (const stop of ['abort', 'timeout', 'close']) {
      const controller = new AbortController();
      const work = f.cliToken('gh', 'github.com', controller.signal);
      const done = expect(work).rejects.toMatchObject({
        code: stop === 'timeout' ? 'integrations.account_expired' : 'rpc.cancelled',
      });
      const live = () =>
        f.db.conn.prepare('SELECT count(*) FROM processes WHERE ended_at IS NULL').pluck().get();
      await vi.waitFor(() => expect(live()).toBe(1));
      if (stop === 'abort') controller.abort();
      if (stop === 'timeout') f.clock.advance(5000);
      if (stop === 'close') await f.close();
      await done;
      expect(live()).toBe(0);
    }
  },
);

it.skipIf(process.platform === 'win32')(
  'L16 §5.1: finds a CLI of Homebrew although the app that Finder opened has a short PATH',
  async () => {
    const f = fixture((home) => [join(home, 'homebrew')]);
    await mkdir(join(f.home, 'homebrew'));
    await f.install('echo brew-fixture', 'homebrew/gh');
    expect(await f.cliAvailable('gh', { kind: 'new' }, desktop)).toBe(true);
    // What the PATH of the person names comes first.
    await f.install('echo path-fixture');
    expect(await f.cliToken('gh', 'github.com')).toBe('path-fixture');
  },
);

it('L16 §5.1: knows where each system installs the CLI', () => {
  const home = '/Users/maya';
  expect(installFolders('darwin', { HOME: home })).toEqual([
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/Users/maya/.local/bin',
  ]);
  expect(installFolders('linux', { HOME: home })).toContain('/home/linuxbrew/.linuxbrew/bin');
  // Windows gives every app the whole PATH.
  expect(installFolders('win32', { USERPROFILE: 'C:\\Users\\maya' })).toEqual([]);
  expect(installFolders('darwin', {})).toEqual(['/opt/homebrew/bin', '/usr/local/bin']);
});
