import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import type { Principal } from '@koda/contracts/principal';
import { AppAboutFullSchema } from '@koda/contracts/rpc/settings';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import { tempDir } from '../../kernel/testing';
import { createInProcessClient } from '../client';
import { fakeHostBridge, fakeOsUser, openTestCore, type TestCoreOptions } from '../testing';

/** L26 §3 `profile.*`, `onboarding.*` and `app.*` through the real router and compose. */

const DEVICE: Principal = 'device:dev_01JF00000000000000000000AA';
const KEY = '01JF0000000000000000000KEY';

let t: ReturnType<typeof openTestCore> | undefined;
const cleanups: (() => void)[] = [];
afterEach(() => {
  t?.close();
  for (const fn of cleanups.splice(0)) fn();
});

function open(options: TestCoreOptions = {}) {
  t = openTestCore({}, undefined, {
    ...options,
    guards: { scopes: { scopesOf: () => ['read'] } },
  });
  const core = t.core;
  return {
    local: createInProcessClient(core),
    device: createInProcessClient(core, DEVICE),
  };
}

async function code(call: Promise<unknown>): Promise<string> {
  try {
    await call;
    return 'ok';
  } catch (error) {
    return toKodaError(error).code;
  }
}

describe('app.about and onboarding.status for devices', () => {
  it('L26 AC 27: a device gets only version and contractVersion; onboarding.status with read', async () => {
    const { local, device } = open();
    expect(await device.app.about({})).toEqual({
      version: '9.9.9-test',
      contractVersion: CONTRACT_VERSION,
    });
    expect(await device.onboarding.status({})).toEqual({ firstRun: true });
    const full = await local.app.about({});
    expect(AppAboutFullSchema.parse(full)).toMatchObject({
      version: '9.9.9-test',
      contractVersion: CONTRACT_VERSION,
      dataDir: t?.dataDir,
      logsDir: join(t?.dataDir ?? '', 'logs'),
      commit: null,
    });
  });
});

describe('profile', () => {
  it('L26 AC 13: compose creates the profile from git config in a temp HOME', async () => {
    const home = tempDir();
    cleanups.push(home.cleanup);
    writeFileSync(join(home.path, '.gitconfig'), '[user]\n\tname = Grace Hopper\n');
    const { local } = open({ ports: { osUser: fakeOsUser({ homeDir: home.path }) } });
    expect(await local.profile.get({})).toEqual({
      id: 'usr_local',
      name: 'Grace Hopper',
      email: null,
      initials: 'GH',
    });
    expect((await local.system.boot({})).profile.name).toBe('Grace Hopper');
  });

  it('profile.update and clearAvatar are local-only and bump the profile topic', async () => {
    const { local, device } = open();
    expect(await code(device.profile.update({ name: 'Eve' }))).toBe('rpc.forbidden');
    const result = await local.profile.update({ name: 'Ada Lovelace' });
    expect(result.value.initials).toBe('AL');
    expect(t?.core.feed.read(0)).toMatchObject({
      type: 'items',
      items: [{ topic: 'profile', entityId: 'usr_local', op: 'upsert' }],
    });
    expect((await local.profile.clearAvatar({})).value.name).toBe('Ada Lovelace');
    expect(await device.profile.get({})).toMatchObject({ name: 'Ada Lovelace' });
  });
});

describe('onboarding.complete', () => {
  it('L26 AC 9: completes once; a repeat returns the same landing (no agents → /agents)', async () => {
    const { local } = open();
    const first = await local.onboarding.complete({ skipped: false, idempotencyKey: KEY });
    expect(first.value.landing).toEqual({ kind: 'route', path: '/agents' });
    const again = await local.onboarding.complete({ skipped: false, idempotencyKey: KEY });
    expect(again.value.landing).toEqual(first.value.landing);
    expect((await local.onboarding.status({})).firstRun).toBe(false);
    expect((await local.system.boot({})).onboarding.firstRun).toBe(false);
  });
});

describe('app.revealPath and app.chooseFolder', () => {
  it('reveals the logs folder and the workspace folder through main', async () => {
    const host = fakeHostBridge({ 'os.showItemInFolder': () => ({ ok: true }) });
    const { local } = open({ ports: { hostBridge: host } });
    await local.app.revealPath({ which: 'logs' });
    await local.app.revealPath({ which: 'workspace' });
    const paths = host.calls.filter((c) => c.method === 'os.showItemInFolder').map((c) => c.params);
    expect(paths).toEqual([{ path: join(t?.dataDir ?? '', 'logs') }, { path: '/home/ada/Koda' }]);
  });

  it('opens the notices of the package, and nothing where there are none', async () => {
    const { path: resourcesDir, cleanup } = tempDir();
    cleanups.push(cleanup);
    const host = fakeHostBridge({ 'os.openPath': () => ({ ok: true }) });
    const { local, device } = open({ ports: { hostBridge: host, resourcesDir } });
    expect(await code(local.app.revealPath({ which: 'notices' }))).toBe('storage.invalid_dir');
    const path = join(resourcesDir, 'THIRD_PARTY_NOTICES.txt');
    writeFileSync(path, 'notices');
    await local.app.revealPath({ which: 'notices' });
    expect(await code(device.app.revealPath({ which: 'notices' }))).not.toBe('ok');
    const opened = host.calls.filter((c) => c.method === 'os.openPath').map((c) => c.params);
    expect(opened).toEqual([{ path }]);
  });

  it('opens the folder dialog at the current value and reports a cancel', async () => {
    const answers = ['/home/ada/Work', null];
    const host = fakeHostBridge({ 'os.pickFolder': () => ({ path: answers.shift() ?? null }) });
    const { local } = open({ ports: { hostBridge: host } });
    expect((await local.app.chooseFolder({ purpose: 'worktrees' })).value).toEqual({
      path: '/home/ada/Work',
    });
    expect((await local.app.chooseFolder({ purpose: 'workspace' })).value).toEqual({
      cancelled: true,
    });
    const asked = host.calls.filter((c) => c.method === 'os.pickFolder').map((c) => c.params);
    expect(asked[0]).toMatchObject({ defaultPath: '/home/ada/Koda/worktrees' });
  });

  it('fails with core.no_host on a headless Core', async () => {
    const { local } = open();
    expect(await code(local.app.revealPath({ which: 'data' }))).toBe('core.no_host');
  });
});
