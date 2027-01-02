import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { delimiter, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { idSchema } from '@koda/contracts/schemas/ids';
import { migratedTestDb } from '../../db/testing';
import { isKodaError } from '../../kernel';
import { caller } from './fixture';
import { installFixture } from './install-fixture';

const current = installFixture(migratedTestDb);

async function connected() {
  const f = current();
  f.peer();
  await f.detect();
  await f.flag();
  const id = await f.login();
  const read = () => {
    try {
      return f.installs.facts(id, null).revision;
    } catch (error) {
      return isKodaError(error) ? error.code : 'unknown';
    }
  };
  return { ...f, id, read };
}

it.skipIf(process.platform === 'win32')(
  'L05 §5.3 R4060: a routine detection never withdraws an unchanged installation',
  async () => {
    const { t, detect, read } = await connected();
    const before = read();
    const seen: string[] = [];
    const off = t.bus.on('feed.appended', () => seen.push(read()));
    const pass = detect();
    seen.push(read());
    await pass;
    off();
    expect(seen.length).toBeGreaterThan(1);
    expect(new Set(seen)).toEqual(new Set([before]));
  },
);

it.skipIf(process.platform === 'win32')(
  'L05 §5.3 R4060: a replaced, unsupported or missing executable still loses its authority',
  async () => {
    const { peer, detect, read, dir } = await connected();
    const before = read();
    peer('2.1.352');
    const pass = detect();
    expect(read()).toBe('runtime.not_executable');
    await pass;
    expect(read()).toMatch(/^[0-9a-f]{64}$/);
    expect(read()).not.toBe(before);

    // The same file can start reporting another version, such as a launcher that updated its target.
    const path = join(dir.path, 'claude');
    writeFileSync(path, `#!/bin/sh\nread -r v < "${join(dir.path, 'version')}"\necho "$v"\n`, {
      mode: 0o700,
    });
    writeFileSync(join(dir.path, 'version'), '2.1.351\n');
    await detect();
    expect(read()).toMatch(/^[0-9a-f]{64}$/);
    writeFileSync(join(dir.path, 'version'), '1.0.0\n');
    await detect();
    expect(read()).toBe('runtime.version_unsupported');

    unlinkSync(path);
    await detect();
    expect(read()).toBe('runtime.not_installed');
  },
);

it.skipIf(process.platform === 'win32')(
  'L05 §4.2 R4062: a login that lost its CLI is tested again when a boot pass finds it',
  async () => {
    const f = await connected();
    unlinkSync(join(f.dir.path, 'claude'));
    await f.detect();
    expect(f.read()).toBe('runtime.not_installed');
    f.peer();
    f.changeDiscovery('path');
    const { installs, t } = current();
    installs.start();
    t.clock.advance(5000);
    await vi.waitFor(() => expect(installs.facts(f.id, null).credentialId).toBe(f.id));
  },
);

it.skipIf(process.platform === 'win32').each(['background pass', 'first session'])(
  'L05 §5.3 R4062: the %s of a new boot finds a CLI that only the login shell knows',
  async (trigger) => {
    const f = current();
    const bin = join(f.dir.path, 'login-bin');
    mkdirSync(bin);
    renameSync(f.peer(), join(bin, 'claude'));
    writeFileSync(
      f.deps.shell,
      `#!/bin/sh\necho read >> "$HOME/reads"\necho "KODA_PATH=${bin}"\n`,
      { mode: 0o700 },
    );
    const reads = () => readFileSync(join(f.dir.path, 'reads'), 'utf8').split('\n').length - 1;
    await f.detect();
    await f.flag();
    const id = await f.login();
    expect(reads()).toBe(1);
    f.changeDiscovery('system');
    const { installs } = current();
    if (trigger === 'first session') await installs.prepare(id, null);
    else {
      installs.start();
      f.t.clock.advance(5000);
      await vi.waitFor(() => expect(installs.facts(id, null).credentialId).toBe(id));
    }
    expect(installs.facts(id, null).credentialId).toBe(id);
    expect(reads()).toBe(2);
  },
);

it.skipIf(process.platform === 'win32')(
  'L05 §5.3 R2565: a background pass leaves the login shell alone for a user without a CLI',
  async () => {
    const { deps, dir, installs, t, detect } = current();
    writeFileSync(deps.shell, '#!/bin/sh\necho read >> "$HOME/reads"\n', { mode: 0o700 });
    installs.start();
    t.clock.advance(5000);
    const rows = () =>
      t.db.conn.prepare('select count(*) from runtime_installs').pluck().get() as number;
    await vi.waitFor(() => expect(rows()).toBeGreaterThan(3));
    expect(existsSync(join(dir.path, 'reads'))).toBe(false);
    await detect();
    expect(existsSync(join(dir.path, 'reads'))).toBe(true);
  },
);

it.skipIf(process.platform === 'win32')(
  'L05 AC 46 R5913: a CLI that runs on Node works in an app that was started from the Dock',
  async () => {
    const { dir, deps, installs, terminal, peer, detect, flag, login } = current();
    // Only the login shell knows the folder of Node, as with nvm or Homebrew.
    const bin = join(dir.path, 'node-bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'koda-test-node'), '#!/bin/sh\nexec /bin/sh "$@"\n', { mode: 0o700 });
    writeFileSync(deps.shell, `#!/bin/sh\necho "KODA_PATH=${bin}"\n`, { mode: 0o700 });
    const path = peer();
    const program = readFileSync(path, 'utf8').replace(
      '#!/bin/sh',
      '#!/usr/bin/env koda-test-node',
    );
    writeFileSync(path, program);

    expect((await detect()).value[0]).toMatchObject({ installed: true, version: '2.1.351' });
    await flag();
    const credentialId = idSchema('crd').parse(await login());
    expect((await installs.service.probe({ credentialId }, caller)).value.signedIn).toBe(true);
    await installs.service.signIn({ credentialId }, caller);
    expect(terminal.mock.calls[0]?.[0].path?.split(delimiter)).toContain(bin);
  },
);
