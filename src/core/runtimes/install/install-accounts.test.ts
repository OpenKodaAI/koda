import { expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { existsSync, writeFileSync, statSync, realpathSync, unlinkSync } from 'node:fs';
import { migratedTestDb } from '../../db/testing';
import { caller } from './fixture';
import { installFixture, kind } from './install-fixture';

const current = installFixture(migratedTestDb);

it.skipIf(process.platform === 'win32')(
  'L05 §4.2 R4062: the default connection disconnects once and a reinstall tests the login again',
  async () => {
    current().changeDiscovery('path');
    const { deps, installs, peer, detect, flag, login } = current();
    const path = peer();
    await detect();
    await flag();
    const credentialId = await login();
    const disconnected = vi.fn();
    deps.bus.on('provider.disconnected', disconnected);
    unlinkSync(path);
    await detect();
    await detect();
    expect(disconnected).toHaveBeenCalledOnce();
    peer(undefined, 1);
    expect((await detect()).value[0]?.credentials).toMatchObject([
      { id: credentialId, status: 'signed-out' },
    ]);
    unlinkSync(path);
    await detect();
    peer();
    expect((await detect()).value[0]?.credentials).toMatchObject([
      { id: credentialId, status: 'ok' },
    ]);
    expect(installs.facts(credentialId, null).credentialId).toBe(credentialId);
  },
);

it.skipIf(process.platform === 'win32')(
  'L05 AC 5 signed out stays disconnected and duplicate system login is rejected',
  async () => {
    const { installs, peer, detect, flag, login } = current();
    peer(undefined, 1);
    await detect();
    await flag();
    const credentialId = await login(false);
    expect((await installs.service.probe({ credentialId }, caller)).value.signedIn).toBe(false);
    expect(
      (await installs.subscriptions.subscriptionOptions({}, caller)).find((s) => s.runtime === kind)
        ?.signedIn,
    ).toBe(false);
    await expect(login(false)).rejects.toMatchObject({ code: 'runtime.system_login_exists' });
  },
);
it.skipIf(process.platform === 'win32')(
  'L05 AC 6 L05 AC 7 L05 AC 18 L05 AC 21 isolated CLI sign-in and system login are distinct, without assumed mediation',
  async () => {
    const { t, installs, terminal, peer, detect, flag, login } = current();
    peer();
    await detect();
    await flag();
    const credentialId = await login();
    const facts = installs.facts(credentialId, null);
    expect((await installs.service.capabilities({ credentialId }, caller)).permissionModes).toEqual(
      ['plan', 'full-access'],
    );
    expect(facts).toMatchObject({ mediation: 'none', effort: true, systemLogin: false });
    await installs.service.signIn({ credentialId }, caller);
    const cmd = terminal.mock.calls[0]?.[0];
    expect(cmd?.env.NOT_ALLOWED).toBeUndefined();
    expect(cmd?.callbacks).toBeUndefined();
    const home = join(realpathSync(t.dir), 'runtimes', kind, credentialId);
    expect(cmd?.env.CLAUDE_CONFIG_DIR).toBe(home);
    expect(statSync(home).mode & 0o777).toBe(0o700);
    expect(installs.facts(await login(false), null).systemLogin).toBe(true);
    installs.expired(credentialId);
    expect(() => installs.facts(credentialId, null)).toThrow(
      expect.objectContaining({ code: 'provider.cli_signed_out' }),
    );
  },
);
it.skipIf(process.platform === 'win32')(
  'L05 §5 account comparison is installation-bound, measured and revoked on logout',
  async () => {
    const { dir, installs, peer, detect, flag, login } = current();
    peer();
    await detect();
    await flag();
    const isolated = await login();
    const system = await login(false);
    const listing = async () =>
      (await installs.service.list({}, caller)).find((entry) => entry.kind === kind);
    const entry = await listing();
    expect(entry).toMatchObject({
      disclosureVersion: 1,
      installable: true,
      loginAvailable: true,
      oneShot: false,
    });
    expect(entry?.credentials).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: isolated, isolated: true, sameAccountAsSystem: true }),
        expect.objectContaining({ id: system, isolated: false }),
      ]),
    );
    expect(JSON.stringify(entry)).not.toContain('a@example.test');
    expect(JSON.stringify(entry)).not.toContain(dir.path);
    installs.expired(system);
    expect((await listing())?.credentials.find((c) => c.id === isolated)).not.toHaveProperty(
      'sameAccountAsSystem',
    );
  },
);
it.skipIf(process.platform === 'win32')(
  'L06 §5.8 switched session capabilities do not inherit the saved agent credential',
  async () => {
    const { t, deps, installs, peer, detect, flag, login } = current();
    peer();
    await detect();
    await flag();
    const id = await login();
    const agentId = t.ids.next('agt'),
      sessionId = t.ids.next('ses');
    const resolve = vi.fn(() => ({ id, hostId: null }));
    deps.sessionCredential = resolve;
    expect(
      (await installs.service.capabilities({ agentId, sessionId }, caller)).permissionModes,
    ).toEqual(['plan', 'full-access']);
    expect(resolve).toHaveBeenCalledWith(agentId, sessionId);
    await expect(async () =>
      installs.service.capabilities({ agentId, sessionId, hostId: t.ids.next('hst') }, caller),
    ).rejects.toMatchObject({ code: 'runtime.blocked_by_policy' });
    deps.agentCredential = () => id;
    delete deps.sessionCredential;
    await expect(async () =>
      installs.service.capabilities({ agentId, sessionId }, caller),
    ).rejects.toMatchObject({ code: 'provider.not_found' });
  },
);
it('L05 AC 28 matches accounts before age and leaves callbacks to the host terminal', async () => {
  const { t, deps, installs, terminal } = current();
  const hostId = t.ids.next('hst');
  const runtime = 'codex';
  const directory = vi.fn((id: string) => '/n/test/cli/' + id);
  const scratch = vi.fn(() => ({ dir: '/scratch', close: vi.fn() }));
  const forward = vi.fn();
  deps.signInNotice = vi.fn();
  let account = 'first';
  const probe = vi.fn(async () => ({ signedIn: true, account, models: 0, listing: [] }));
  deps.remote = () => ({
    platform: 'linux',
    env: { HOME: '/remote' },
    shell: '/bin/sh',
    executable: () => ({ path: '/bin/codex', stamp: 'remote' }),
    directory,
    remove: vi.fn(),
    scratch,
    forward,
    probe,
    run: async () => ({ stdout: 'codex-cli 0.178.0', code: 0 }),
  });
  await installs.service.detect({ kind: runtime, hostId }, caller);
  await installs.service.setFlag({ kind: runtime, disclosureVersion: 1, enabled: true }, caller);
  const add = async (target: string) =>
    (await installs.service.addLogin({ runtime, hostId: target, isolated: true }, caller)).value
      .credentialId;
  const oldest = await add(hostId);
  account = 'match';
  const other = await add(hostId);
  const sourceHost = t.ids.next('hst'),
    source = await add(sourceHost);
  expect(installs.facts(source, hostId).credentialId).toBe(other);
  expect(Object.keys(installs.facts(source, hostId))).not.toContain('env');
  installs.expired(other);
  expect(installs.facts(source, hostId).credentialId).toBe(oldest);
  installs.expired(oldest);
  expect(() => installs.facts(source, hostId)).toThrow(
    expect.objectContaining({ code: 'runtime.host_login_missing' }),
  );
  let resolveExit!: (code: number) => void;
  const exited = new Promise<number>((resolve) => {
    resolveExit = resolve;
  });
  terminal.mockResolvedValueOnce({ id: t.ids.next('trm'), exited });
  await installs.service.signIn({ credentialId: oldest }, caller);
  expect(terminal.mock.calls[0]?.[0]).toMatchObject({
    hostId,
    argv: ['/usr/bin/env', 'CODEX_HOME=/n/test/cli/' + oldest, '/bin/codex', 'login'],
    env: {},
  });
  expect(forward).not.toHaveBeenCalled();
  expect(terminal.mock.calls[0]?.[0].callbacks).toBeDefined();
  resolveExit(0);
  await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(4));
  expect(forward).not.toHaveBeenCalled();
});
it.skipIf(process.platform === 'win32')(
  'L05 AC 5 inconclusive status is an error on first probe and never marks the login as connected',
  async () => {
    const { installs, peer, detect, flag, login } = current();
    const path = peer();
    writeFileSync(path, '#!/bin/sh\necho 2.1.351\n');
    await detect();
    await flag();
    const id = await login();
    expect(
      (await installs.service.list({}, caller))
        .find((r) => r.kind === kind)
        ?.credentials.find((c) => c.id === id)?.status,
    ).toBe('error');
  },
);

it.skipIf(process.platform === 'win32').each(['exits', 'never exits'])(
  'L05 §5.5 R4063: a removed directory waits for a process that %s, within a bound',
  async (outcome) => {
    const { t, deps, installs, peer, detect, flag, login } = current();
    let exit!: () => void;
    const stop = vi.fn(() => new Promise<void>((resolve) => (exit = resolve)));
    deps.loginEnded = stop;
    peer();
    await detect();
    await flag();
    const id = await login();
    const config = join(realpathSync(t.dir), 'runtimes', kind, id);
    t.db.write((tx) => installs.providers.remove(tx, id));
    expect(stop).toHaveBeenCalledWith(id, true);
    await Promise.resolve();
    expect(existsSync(config)).toBe(true);
    if (outcome === 'exits') exit();
    else t.clock.advance(5000);
    await vi.waitFor(() => expect(existsSync(config)).toBe(false));
  },
);
