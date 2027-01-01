import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startFakeSsh, type FakeSsh } from '../../../test/fake-ssh';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { browseHost } from './browse';
import type { HostLink } from './ports';
import { createHostFiles, SFTP_IDLE_MS } from './posix/files';
import { hostRig, type HostRig } from './registry/testing';

let t: MigratedTestDb;
let rig: HostRig;
let fake: FakeSsh;
let home: string;
let link: HostLink;
beforeEach(async () => {
  t = migratedTestDb();
  rig = hostRig(t);
  home = realpathSync(mkdtempSync(join(tmpdir(), 'koda-host-')));
  fake = await startFakeSsh({ users: rig.users, home });
  const id = rig.add('box', { address: fake.host, port: fake.port });
  rig.trust(id, fake);
  link = await rig.links.need(id);
});
afterEach(async () => {
  rig.links.stop();
  await fake.close();
  t.close();
  rmSync(home, { recursive: true, force: true });
});
const filesOf = () =>
  createHostFiles(
    link,
    { replace: () => Promise.resolve(), isFull: () => Promise.resolve(false) },
    t.clock,
  );

describe.skipIf(process.platform === 'win32')('hosts.browse', () => {
  it('lists folders and the links to folders, from the home folder on', async () => {
    for (const name of ['code', '.config', 'a b']) mkdirSync(join(home, name));
    writeFileSync(join(home, 'notes.txt'), '');
    symlinkSync(join(home, 'code'), join(home, 'link'));
    symlinkSync(join(home, 'notes.txt'), join(home, 'to-file'));
    symlinkSync(join(home, 'gone'), join(home, 'to-nothing'));
    const driver = { files: filesOf(), home };
    const expected = {
      entries: [
        { name: '.config', kind: 'dir' },
        { name: 'a b', kind: 'dir' },
        { name: 'code', kind: 'dir' },
        { name: 'link', kind: 'link' },
      ],
      truncated: false,
    };
    expect(await browseHost(driver, '~')).toEqual(expected);
    expect(await browseHost(driver, home)).toEqual(expected);
    expect(await browseHost(driver, '~/link/..')).toEqual(expected);
    expect(await browseHost(driver, 'code')).toEqual({ entries: [], truncated: false });
    for (const path of ['~/gone', '~/notes.txt'])
      await expect(browseHost(driver, path)).rejects.toMatchObject({ code: 'host.path_denied' });
    if (process.getuid?.() === 0) return;
    chmodSync(join(home, 'code'), 0);
    await expect(browseHost(driver, '~/code')).rejects.toMatchObject({ code: 'host.path_denied' });
  });

  it('L24b §4.1: a file session without work ends, and the next request opens one', async () => {
    const files = filesOf();
    const sessions = () => fake.log.requests.filter((name) => name === 'sftp').length;
    await files.create(join(home, 'one'), Buffer.from('ahoy'), 0o600);
    t.clock.advance(SFTP_IDLE_MS - 1);
    expect((await files.read(join(home, 'one'), { offset: 0, length: 9 })).toString()).toBe('ahoy');
    t.clock.advance(SFTP_IDLE_MS - 1);
    await files.lstat(home);
    expect(sessions()).toBe(1);
    t.clock.advance(SFTP_IDLE_MS);
    // At once, while the old one still ends.
    expect(await files.lstat(home)).toMatchObject({ kind: 'dir' });
    expect(sessions()).toBe(2);
  });
});
