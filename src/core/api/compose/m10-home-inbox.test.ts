import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { createInProcessClient } from '../client';
import { calls, homeOf } from './m10-home-fixture';
import { mirrorPair, said } from './m10-mirror-fixture';

/** What a host kept and could not be done, as the person of the desktop meets it (L25 §5.13). */

const TIME = { timeout: 60_000 };
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
const OTHER = 'hst_00000000000000000000000001' as const;
const PHONE = 'dev_00000000000000000000000001';
const MINUTE = 60_000;
const later = (turn: object) => ({ ...turn, delayMs: MINUTE });

describe.skipIf(process.platform === 'win32')('a change that waits for the person', TIME, () => {
  it('L25 AC 31: is an item with what it holds, and ends when it is discarded or applied', async () => {
    const h = await pair({ writes: true });
    const home = homeOf(h);
    const [gone, back] = await Promise.all(
      ['Gone', 'Back'].map(
        async (title) => (await h.t.client.tasks.create({ title })).value.id as string,
      ),
    );
    const key = `sk-ant-api03-${'k1'.repeat(47)}`;
    await h.load([
      later(
        calls(
          ['task_update', { task_id: gone, title: 'Never', description: `Use ${key}` }],
          ['task_update', { task_id: back, title: 'Renamed' }],
        ),
      ),
      said('Done'),
    ]);
    const { conversationId, runId } = await home.starts();
    await h.away();
    h.p.host.clock.advance(MINUTE);
    await h.until(() => home.hostStatus(runId)).toBe('completed');
    const row = home.one<Record<string, unknown>>('select * from tasks where id = ?', back);
    h.t.db.prepare('delete from tasks').run();
    await h.back();
    await h
      .until(() => home.kept().map(({ outcome }) => outcome))
      .toEqual(['needs_user', 'needs_user']);

    const { inbox, needsYou, hosts, tasks } = h.t.client;
    const waiting = async () => (await inbox.list({ filter: 'needs-you' })).items;
    await expect.poll(waiting).toHaveLength(2);
    const items = await waiting();
    const about = (word: string) => items.find(({ detail }) => detail?.includes(word));
    const [first, second] = [about('Never'), about('Renamed')];
    for (const item of [first, second])
      expect(item).toMatchObject({
        ...{ variant: 'deferred-write', href: `/chat/${conversationId}`, agentId: h.agentId },
        title: { key: 'inbox.deferred_needs_user', params: { service: 'task_update' } },
        actions: [{ id: 'apply' }, { id: 'discard' }, { id: 'open' }],
      });
    expect(first?.detail).toContain('Use ');
    expect(first?.detail).not.toContain(key);
    expect((await needsYou.list({})).items).toMatchObject([
      { key: `home:${home.kept()[0]!.call_id}`, reason: 'deferred' },
      { key: `home:${home.kept()[1]!.call_id}`, reason: 'deferred' },
    ]);

    // A phone that may only read sees them, and can do nothing about them.
    h.t.db
      .prepare(
        `insert into remote_devices (id, name, platform, public_key, origin, scopes, paired_at,
           expires_at) values (?, 'Phone', 'ios', zeroblob(32), 'http://127.0.0.1:7317', '["read"]', 0, ?)`,
      )
      .run(PHONE, Number.MAX_SAFE_INTEGER);
    const phone = createInProcessClient(h.t.core, `device:${PHONE}`);
    const seen = (await phone.inbox.list({ filter: 'needs-you' })).items;
    expect(seen).toHaveLength(2);
    expect(seen.flatMap(({ actions }) => actions)).toEqual([
      expect.objectContaining({ id: 'open' }),
      expect.objectContaining({ id: 'open' }),
    ]);
    const call = first!.deferred!;
    await expect(phone.hosts.resolveDeferred({ ...call, action: 'apply' })).rejects.toMatchObject({
      code: 'rpc.forbidden',
    });
    // Another host has no such call.
    await expect(
      hosts.resolveDeferred({ ...call, hostId: OTHER, action: 'apply' }),
    ).rejects.toMatchObject({ code: 'host.deferred_not_found' });
    // It still cannot be done, so it still waits.
    await expect(hosts.resolveDeferred({ ...call, action: 'apply' })).rejects.toBeDefined();
    expect(await waiting()).toHaveLength(2);

    await hosts.resolveDeferred({ ...call, action: 'discard' });
    await expect.poll(async () => (await waiting()).map(({ id }) => id)).toEqual([second!.id]);
    const names = Object.keys(row);
    h.t.db
      .prepare(`insert into tasks (${names.join()}) values (${names.map(() => '?').join()})`)
      .run(...Object.values(row));
    await hosts.resolveDeferred({ ...second!.deferred!, action: 'apply' });
    expect((await tasks.get({ id: back as `tsk_${string}` })).title).toBe('Renamed');
    await expect.poll(waiting).toEqual([]);
    expect((await needsYou.count({})).count).toBe(0);
    await expect(hosts.resolveDeferred({ ...call, action: 'apply' })).rejects.toMatchObject({
      code: 'host.deferred_not_found',
    });
    const closed = (await inbox.list({ filter: 'all', showRead: true })).items;
    for (const id of [first!.id, second!.id])
      expect(closed.find((item) => item.id === id)).toMatchObject({
        read: true,
        actions: [{ id: 'open' }],
      });
  });
});
