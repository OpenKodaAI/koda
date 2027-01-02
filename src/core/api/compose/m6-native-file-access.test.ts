import { nativeFileLimit } from '../../integrations';
import { KodaError } from '../../kernel';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture } from './m4-fixture';
import { expect, it, vi } from 'vitest';
import { makeCanary } from '../../../../test/canaries';
import { deliversFiles } from './m6-native-access';
import { accessFixture, file } from './m6-native-access-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
it('L16 AC 27: binds inert bytes to the authorized running call and charges that agent only', async () => {
  const h = await accessFixture('dropbox', desktop);
  const { t, agent, storage } = h;
  const runId = await h.send(file);
  await t.waitForRun(runId);
  expect(h.error()).toBeUndefined();
  const row = t.db
    .prepare(
      `select f.blob_id id,b.mime,b.size_bytes size,c.agent_id actor,c.status
    from native_tool_files f join tool_calls c on c.step_id=f.step_id join blobs b on b.id=f.blob_id
    where c.run_id=?`,
    )
    .get(runId);
  expect(row).toMatchObject({
    mime: 'application/octet-stream',
    size: 11,
    actor: agent.id,
    status: 'done',
  });
  expect(storage.accounting.summary(agent.id).usedBytes).toBeGreaterThanOrEqual(11);
});

it('L16 AC 27: only the tools that read a file or a message bring files', () => {
  expect(deliversFiles('microsoft', 'read_file')).toBe(true);
  expect(deliversFiles('microsoft', 'read_message')).toBe(true);
  expect(deliversFiles('gmail', 'read_message')).toBe(true);
  expect(deliversFiles('microsoft', 'search_messages')).toBe(false);
  expect(deliversFiles('dropbox', 'read_message')).toBe(false);
});

it.each(['name', 'value', 'ref', 'cancel'] as const)(
  'L14 §5, L16 AC 27: %s cannot leave a native file',
  async (reason) => {
    const h = await accessFixture('dropbox', desktop);
    const { t, account, configure, storage, source } = h;
    if (reason === 'name') configure('../escape', 'bytes');
    if (reason === 'ref') configure('data.bin', 'secret://unavailable');
    if (reason === 'value') {
      const marker = makeCanary();
      h.secrets.redactor.prime(account, [marker]);
      configure('data.bin', marker);
    }
    if (reason === 'cancel') {
      const measure = storage.accounting.ensureMeasured;
      vi.spyOn(storage.accounting, 'ensureMeasured').mockImplementation(async (id) => {
        await measure(id);
        source.abort();
      });
    }
    const runId = await h.send(file);
    await t.waitForRun(runId);
    expect(h.error()).toBeDefined();
    expect(t.db.prepare('select count(*) from native_tool_files').pluck().get()).toBe(0);
  },
);

it('L02 §5, L16 AC 27: two deliveries of one digest share a single step charge', async () => {
  const h = await accessFixture('dropbox', desktop);
  const { native, t, storage } = h;
  const execute = native.execute;
  const put = vi.spyOn(storage.blobs, 'put');
  const delta = vi.spyOn(storage.accounting, 'applyDelta');
  let same = false;
  vi.spyOn(native, 'execute').mockImplementation((ctx, name, args) => {
    const save = ctx.storeBlob;
    if (!save) throw new Error('missing writer');
    return execute(
      {
        ...ctx,
        async storeBlob(input) {
          const a = await save(input);
          const b = await save({ ...input, name: 'second.dat' });
          same = a === b;
          return a;
        },
      },
      name,
      args,
    );
  });
  const runId = await h.send(file);
  await t.waitForRun(runId);
  expect(h.error()).toBeUndefined();
  expect(same).toBe(true);
  expect(put.mock.calls.filter(([, owner]) => owner.kind === 'tool_result')).toHaveLength(1);
  expect(delta.mock.calls.filter(([, , change]) => change.artifacts === 11)).toHaveLength(1);
  expect(t.db.prepare('select count(*) from native_tool_files').pluck().get()).toBe(1);
});

it.each(['quota', 'workspace', 'bind', 'abort', 'aggregate'] as const)(
  'L02 §5, L16 AC 27: releases reservations and removes file associations on %s failure',
  async (reason) => {
    const h = await accessFixture('dropbox', desktop);
    const { native, t, storage, source } = h;
    const { accounting, blobs } = storage;
    const reserve = accounting.reserve,
      workspace = accounting.reserveWorkspace;
    const released: string[] = [];
    vi.spyOn(accounting, 'reserve').mockImplementation((agent, size) => {
      if (reason === 'quota') throw new KodaError('storage.quota_exceeded');
      const held = reserve(agent, size);
      return {
        release() {
          held.release();
          released.push('agent');
        },
      };
    });
    vi.spyOn(accounting, 'reserveWorkspace').mockImplementation((size, kind) => {
      if (reason === 'workspace') throw new KodaError('upload.quota');
      const held = workspace(size, kind);
      return {
        release() {
          held.release();
          released.push('workspace');
        },
      };
    });
    if (reason === 'abort' || reason === 'bind') {
      const put = blobs.put;
      vi.spyOn(blobs, 'put').mockImplementation((bytes, owner, options) =>
        owner.kind !== 'tool_result'
          ? put(bytes, owner, options)
          : put(bytes, owner, {
              ...options,
              bind(tx, id, size) {
                if (reason === 'abort') source.abort();
                options?.bind?.(tx, id, size);
                if (reason === 'bind') throw new KodaError('db.busy');
              },
            }),
      );
    }
    if (reason === 'aggregate') {
      const execute = native.execute;
      vi.spyOn(native, 'execute').mockImplementation((ctx, name, args) => {
        const save = ctx.storeBlob;
        if (!save) throw new Error('missing writer');
        return execute(
          {
            ...ctx,
            async storeBlob(input) {
              await save(input);
              return save({ ...input, bytes: new Uint8Array(nativeFileLimit) });
            },
          },
          name,
          args,
        );
      });
    }
    const runId = await h.send(file);
    await t.waitForRun(runId);
    expect(h.error()).toBeDefined();
    if (reason === 'aggregate') expect(h.error()).toBe('net.too_large');
    expect(released).toEqual(
      reason === 'quota' ? [] : reason === 'workspace' ? ['agent'] : ['workspace', 'agent'],
    );
    expect(t.db.prepare('select count(*) from native_tool_files').pluck().get()).toBe(0);
    expect(
      t.db
        .prepare(
          `select count(*) from blob_refs r join tool_calls t on t.step_id=r.owner_id
      where t.run_id=? and r.owner_kind='tool_result'`,
        )
        .pluck()
        .get(runId),
    ).toBe(0);
  },
);
