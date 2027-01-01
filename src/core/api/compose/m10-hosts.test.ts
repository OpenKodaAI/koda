import { expect, it, onTestFinished } from 'vitest';
import type { z } from 'zod';
import type { StatusWatchItemSchema } from '@koda/contracts/entities/status';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, POLL } from './m4-fixture';
import { hostsOf } from './m10-hosts-fixture';

/** Hosts in the composed Core: the list, the status bar, the inbox and what goes with a host. */

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
async function open() {
  const t = await desktop();
  return { t, hosts: hostsOf(t) };
}

it('L22 AC 28: this computer and the hosts that are online count, and a change shows within 250 ms', async () => {
  const { t, hosts } = await open();
  const counts = async () => {
    const { hostsOnline, hostsTotal } = await t.client.status.snapshot({});
    return [hostsOnline, hostsTotal];
  };
  expect(await counts()).toEqual([1, 1]);
  const [near, far] = [await hosts.server(), await hosts.server()];
  const first = await hosts.add('near', near);
  const second = await hosts.add('far', far);
  await hosts.trust(first, near);
  expect(await counts()).toEqual([2, 3]);
  expect(await t.client.code.listHosts({})).toEqual([
    expect.objectContaining({ id: 'hst_local', kind: 'local', status: 'online' }),
    { id: second, name: 'far', kind: 'ssh', address: far.host, status: 'offline' },
    { id: first, name: 'near', kind: 'ssh', address: near.host, status: 'online' },
  ]);

  const stop = new AbortController();
  onTestFinished(() => {
    stop.abort();
  });
  const items: z.infer<typeof StatusWatchItemSchema>[] = [];
  const stream = await t.client.status.watch(
    { clientId: 'in-process', visible: true, focused: true },
    { signal: stop.signal },
  );
  void (async () => {
    for await (const item of stream) items.push(item);
  })().catch(() => undefined);
  await expect.poll(() => items.length).toBe(1);
  t.clock.advance(1_000);
  await hosts.trust(second, far);
  t.clock.advance(250);
  await expect
    .poll(() => items.map((item) => ('patch' in item ? item.patch.hostsOnline : null)))
    .toContain(3);
  expect(await counts()).toEqual([3, 3]);
  await t.client.hosts.archive({ id: second });
  expect(await counts()).toEqual([2, 2]);
});

it('L25 §5.2: a host that is lost says so in the inbox until it is back', async () => {
  const { t, hosts } = await open();
  const fake = await hosts.server();
  const id = await hosts.add('studio', fake);
  await hosts.trust(id, fake);
  await t.client.hosts.update({ id, patch: { keepConnected: true } });
  await hosts.reaches(id, 'online');
  const told = async () =>
    (await t.client.inbox.list({ filter: 'all', showRead: true })).items
      .filter(({ href }) => href === '/settings/hosts')
      .map(({ title, read }) => ({ title, read }));
  fake.link.cut();
  await hosts.reaches(id, 'backoff');
  const title = { key: 'inbox.host_offline', params: { host: 'studio' } };
  await expect.poll(told).toEqual([{ title, read: false }]);
  fake.link.restore();
  // Only the wait goes by on the clock of the test. The login itself takes real time.
  await expect
    .poll(async () => {
      const now = await hosts.state(id);
      if (now === 'backoff') t.clock.advance(1_000);
      return now;
    }, POLL)
    .toBe('online');
  await expect.poll(told).toEqual([{ title, read: true }]);
});

it.skipIf(process.platform === 'win32')(
  'L24b §5.23, R72: what the user accepted for a host goes with it',
  async () => {
    const { t, hosts } = await open();
    const fake = await hosts.server();
    const id = await hosts.add('studio', fake);
    await hosts.trust(id, fake);
    const kept = await hosts.add('other', await hosts.server());
    for (const target of [id, kept]) {
      await t.client.guardrails.setAllowUnsandboxed({
        hostId: target,
        value: true,
        acknowledge: true,
      });
      t.db
        .prepare(
          `insert into runtime_full_access_acks (id, runtime, target_key, rows_json, ack_version,
           accepted_at, accepted_by) values (?, 'codex', ?, '[]', 1, 0, 'local-desktop')`,
        )
        .run('rfa_' + target, target);
    }
    const targets = (table: string) =>
      t.db.prepare(`select target_key from ${table} where target_key <> 'local'`).pluck().all();
    const { value } = await t.client.hosts.forget({ id });
    expect(value).toMatchObject({ removed: true, unreachable: false });
    expect(targets('unsandboxed_targets')).toEqual([kept]);
    expect(targets('runtime_full_access_acks')).toEqual([kept]);
  },
);

it('L24b §5.3, R5352: what the user accepted for a machine does not count for another one', async () => {
  const { t, hosts } = await open();
  const fake = await hosts.server();
  const id = await hosts.add('studio', fake);
  await hosts.trust(id, fake);
  await t.client.guardrails.setAllowUnsandboxed({ hostId: id, value: true, acknowledge: true });
  t.db
    .prepare(
      `insert into runtime_full_access_acks (id, runtime, target_key, rows_json, ack_version,
         accepted_at, accepted_by) values ('rfa_1', 'codex', ?, '[]', 1, 0, 'local-desktop')`,
    )
    .run(id);
  const accepted = () =>
    ['unsandboxed_targets', 'runtime_full_access_acks'].map((table) =>
      t.db.prepare(`select count(*) from ${table} where target_key = ?`).pluck().get(id),
    );

  // The same machine under another address is the same one.
  const moved = await hosts.server({ hostKeys: [fake.hostKey] });
  await t.client.hosts.update({ id, patch: { address: moved.host, port: moved.port } });
  await t.client.hosts.connect({ id });
  await hosts.reaches(id, 'online');
  expect(accepted()).toEqual([1, 1]);

  const other = await hosts.server();
  await t.client.hosts.update({ id, patch: { address: other.host, port: other.port } });
  await t.client.hosts.connect({ id }).catch(() => undefined);
  await expect.poll(() => hosts.state(id), POLL).toBe('blocked');
  expect(accepted()).toEqual([1, 1]);
  await t.client.hosts.trustKey({ id, sha256: other.hostKey.fingerprint });
  expect(accepted()).toEqual([0, 0]);
});
