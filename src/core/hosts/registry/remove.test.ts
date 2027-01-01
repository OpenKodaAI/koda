import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startFakeSsh, type FakeSsh } from '../../../../test/fake-ssh';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { newNamespace } from './rows';
import { placeOverLink } from './remove';
import { hostRig, type HostRig } from './testing';

const ME = { principal: 'local-desktop', clientId: 'window-1' } as const;
let t: MigratedTestDb;
let rig: HostRig;
let hosts: Awaited<ReturnType<HostRig['registry']>>;
let fake: FakeSsh;
let there: string;
beforeEach(async () => {
  t = migratedTestDb();
  rig = hostRig(t);
  there = mkdtempSync(join(tmpdir(), 'koda-host-'));
  fake = await startFakeSsh({ users: rig.users, home: there });
  hosts = await rig.registry({
    remove: placeOverLink({ ...t, hasCore: () => false, keyOf: () => null }).remove,
  });
});
afterEach(async () => {
  hosts.stop();
  hosts.secrets.close();
  await fake.close();
  t.close();
  rmSync(there, { recursive: true, force: true });
});

const folder = (namespace: string) => join(there, '.koda', 'n', namespace);
function installed(namespace: string): string {
  mkdirSync(join(folder(namespace), 'tools'), { recursive: true });
  writeFileSync(join(folder(namespace), 'tools', 'left.txt'), 'x');
  return folder(namespace);
}

describe.skipIf(process.platform === 'win32')('L24b §5.23', () => {
  it('L24b AC 25: forgetting a host removes our folder, now or at the next connect', async () => {
    const id = rig.add('box', { address: fake.host, port: fake.port });
    rig.trust(id, fake);
    await rig.links.need(id);
    const other = installed(newNamespace(() => new Uint8Array(20).fill(9)));
    const ours = installed(rig.rows.get(id).namespace);
    expect((await hosts.service.forget({ id }, ME)).value).toMatchObject({ removed: true });
    expect([existsSync(ours), existsSync(other)]).toEqual([false, true]);

    installed(rig.rows.get(id).namespace);
    rig.links.disconnect(id);
    fake.link.cut({ refuse: true });
    const { value } = await hosts.service.forget({ id }, ME);
    expect(value).toMatchObject({ removed: false, unreachable: true });
    expect(rig.rows.get(id).cleanup_pending).toBe(true);
    expect((await hosts.service.get({ id }, ME)).cleanupPending).toBe(true);

    fake.link.restore();
    await hosts.service.connect({ id }, ME);
    expect([existsSync(ours), existsSync(other)]).toEqual([false, true]);
    expect(rig.rows.get(id).cleanup_pending).toBe(false);
  });
});
