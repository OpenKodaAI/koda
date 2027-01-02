import { expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { writeFileSync, existsSync } from 'node:fs';
import { migratedTestDb } from '../../db/testing';
import { idSchema } from '@koda/contracts/schemas/ids';
import { caller } from './fixture';
import { installFixture, kind } from './install-fixture';

const current = installFixture(migratedTestDb);

it.skipIf(process.platform === 'win32')(
  'L05 §5.3: a host without CLI access never launches a binary from the ambient search path',
  async () => {
    const { peer, detect, changeDiscovery } = current();
    peer();
    changeDiscovery('disabled');
    expect((await detect()).value[0]).toMatchObject({
      installed: false,
    });
    changeDiscovery('path');
    expect((await detect()).value[0]).toMatchObject({
      installed: true,
    });
  },
);

it.skipIf(process.platform === 'win32')(
  'L05 AC 18 uses the reviewed helper when a Claude hook cannot receive an environment token',
  async () => {
    const { installs, peer, detect, flag, login } = current();
    peer(undefined, 0, '--permission-prompt-tool --effort');
    await detect();
    await flag();
    const id = await login();
    expect(installs.facts(id, null).mediation).toBe('helper');
    expect(installs.tokenVia(kind)).toBe('file');
  },
);
it.skipIf(process.platform === 'win32').each(['2.1.999', '3.0.0'])(
  'L05 §5.3 R5910: Claude Code %s, newer than any tested one, still asks before it acts',
  async (version) => {
    const { installs, peer, detect, flag, login } = current();
    peer(version, 0, '--permission-prompt-tool --effort');
    expect((await detect()).value[0]).toMatchObject({ supported: true, version });
    await flag();
    const id = await login();
    expect(installs.facts(id, null).mediation).toBe('helper');
    expect(
      installs.service.capabilities({ credentialId: idSchema('crd').parse(id) }, caller),
    ).toMatchObject({
      permissionModes: ['ask', 'auto-edit', 'plan', 'full-access'],
    });
  },
);
it.skipIf(process.platform === 'win32')(
  'L05 §5.3 R5910: a Claude Code that lost the permission tool offers no mode that would need it',
  async () => {
    const { installs, peer, detect, flag, login } = current();
    peer('3.0.0', 0, '--effort');
    await detect();
    await flag();
    const id = await login();
    expect(installs.facts(id, null).mediation).toBe('none');
  },
);
it.skipIf(process.platform === 'win32').each([
  ['2.1.295', true],
  ['2.1.294', false],
])(
  'L05 §5.3 R5911: Claude Code %s is supported = %s, by the first version with what Koda needs',
  async (version, supported) => {
    const { peer, detect } = current();
    peer(version);
    expect((await detect()).value[0]).toMatchObject({ installed: true, supported });
  },
);
it.skipIf(process.platform === 'win32')(
  'L05 AC 4 detects the vendor CLI but refuses a below-minimum version',
  async () => {
    const { peer, detect, flag } = current();
    peer('1.0.0');
    expect((await detect()).value[0]).toMatchObject({
      installed: true,
      supported: false,
      version: '1.0.0',
    });
    await expect(flag()).rejects.toMatchObject({ code: 'runtime.version_unsupported' });
  },
);
it.skipIf(process.platform === 'win32')(
  'L05 AC 13 a raw flag cannot replay revoked acceptance',
  async () => {
    const { t, installs, peer, detect, flag, login } = current();
    peer();
    await detect();
    await flag();
    const id = await login();
    await flag(false);
    t.db.conn.prepare("update settings set value='true' where key='runtimes.claudeCli'").run();
    expect(() => installs.facts(id, null)).toThrow(
      expect.objectContaining({ code: 'runtime.disclosure_required' }),
    );
  },
);
it('L05 AC 34 installer prefills without Enter', async () => {
  const { installs, terminal } = current();
  await installs.service.openInstaller({ kind }, caller);
  const prefill = terminal.mock.calls[0]?.[0].prefill;
  expect(prefill).toBeTruthy();
  expect(prefill).not.toMatch(/[\r\n]/);
});
it('L05 AC 43 planted workspace path is never executed', async () => {
  const { t, deps, dir, detect } = current();
  const path = join(deps.workspaceFolder(), 'claude'),
    marker = join(dir.path, 'marker');
  writeFileSync(path, `#!/bin/sh\necho x > "${marker}"`, { mode: 0o700 });
  t.db.conn
    .prepare(
      "insert into runtime_installs(host_id,kind,path,path_source,platform,detected_at) values('hst_local',?,?,'user','linux',0)",
    )
    .run(kind, path);
  await expect(detect()).rejects.toMatchObject({ code: 'runtime.not_executable' });
  expect(existsSync(marker)).toBe(false);
});
it.skipIf(process.platform === 'win32')(
  'L05 AC 43 fresh path and credential identity checked again after approval',
  async () => {
    const { t, installs, peer, detect, flag, login } = current();
    peer();
    await detect();
    await flag();
    const id = await login();
    peer('2.1.352');
    expect(() => installs.facts(id, null)).toThrow(
      expect.objectContaining({ code: 'runtime.not_executable' }),
    );
    t.db.conn.prepare('update provider_credentials set config_dir=null where id=?').run(id);
    expect(() => installs.facts(id, null)).toThrow(
      expect.objectContaining({ code: 'runtime.blocked_by_policy' }),
    );
  },
);
it.skipIf(process.platform === 'win32')(
  'L05 AC 34 closing the installer triggers fresh detection',
  async () => {
    const { t, installs, terminal, peer } = current();
    peer();
    terminal.mockResolvedValueOnce({ id: t.ids.next('trm'), exited: Promise.resolve(0) });
    await installs.service.openInstaller({ kind }, caller);
    await vi.waitFor(async () =>
      expect(
        (await installs.service.list({}, caller)).find((r) => r.kind === kind)?.installed,
      ).toBe(true),
    );
  },
);
it.skipIf(process.platform === 'win32')(
  'L05 AC 4 user detection reads PATH once in an isolated shell, dropping relative entries and startup chatter',
  async () => {
    const { deps, dir, detect } = current();
    const { mkdirSync, readFileSync } = await import('node:fs');
    const bin = join(dir.path, 'login-bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'claude'), '#!/bin/sh\necho 2.1.351\n', { mode: 0o700 });
    writeFileSync(
      deps.shell,
      `#!/bin/sh
 test "$1" = -ilc || exit 1
 test -z "$NOT_ALLOWED" || exit 2
 echo called >> "$HOME/reads"
 echo banner
 echo "KODA_PATH=.:relative:$HOME/login-bin"
 `,
      { mode: 0o700 },
    );
    expect((await detect()).value[0]?.version).toBe('2.1.351');
    await detect();
    expect(readFileSync(join(dir.path, 'reads'), 'utf8')).toBe('called\n');
  },
);
it.skipIf(process.platform === 'win32')(
  'L05 AC 13 discards support when an executable changes before acceptance',
  async () => {
    const { peer, detect, flag } = current();
    peer();
    await detect();
    peer('1.0.0');
    await expect(flag()).rejects.toMatchObject({ code: 'runtime.version_unsupported' });
  },
);
