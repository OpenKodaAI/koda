import type { SandboxStatus } from '@koda/contracts/entities/guardrails';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { fakeCovered } from './testing';
import { createUnsandboxedTargets } from './unsandboxed-targets';

const HOST = 'hst_01JM0CK0000000000000000001';

let t: MigratedTestDb;

function targets(
  options: {
    platform?: NodeJS.Platform;
    local?: SandboxStatus;
    hosts?: Record<string, SandboxStatus>;
  } = {},
) {
  const covered = fakeCovered(t.db);
  const service = createUnsandboxedTargets({
    db: t.db,
    clock: t.clock,
    platform: options.platform ?? 'linux',
    sandbox: {
      status: () => options.local ?? 'unavailable',
      reasonKey: () => 'guardrails.sandbox.reason.bwrap_missing',
    },
    hosts: {
      status: (id) => options.hosts?.[id] ?? null,
      reasonKey: (id) => (options.hosts?.[id] === 'active' ? null : `reason.of.${id}`),
      ids: () => Object.keys(options.hosts ?? {}),
    },
    covered,
    feed: t.feed,
  });
  return { service, covered };
}

function rows() {
  return t.db.conn
    .prepare(
      'SELECT target_key, allow_unsandboxed, ack_at, ack_source FROM unsandboxed_targets ORDER BY target_key',
    )
    .all();
}

beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());

describe('unsandboxed targets (L09 §2.4, §5.10)', () => {
  it('L09 AC 28: execute is denied sandbox_unavailable with its reason key until allowUnsandboxed is on', async () => {
    const { service } = targets();
    expect(service.admitExecute('local')).toEqual({
      kind: 'denied',
      reason: 'sandbox_unavailable',
      reasonKey: 'guardrails.sandbox.reason.bwrap_missing',
    });
    await service.set({ value: true, acknowledge: true }, 'local-desktop');
    expect(service.admitExecute('local')).toEqual({ kind: 'unsandboxed' });
  });

  it('L09 AC 28: turning it on without the acknowledgement fails guardrail.unsandboxed_ack_required', async () => {
    const { service, covered } = targets();
    await expect(service.set({ value: true }, 'local-desktop')).rejects.toMatchObject({
      code: 'guardrail.unsandboxed_ack_required',
    });
    expect(rows()).toEqual([]);
    expect(covered.widened).toEqual([]);
  });

  it('acknowledging records ack_at and ack_source through a covered (signed) write', async () => {
    const { service, covered } = targets();
    t.clock.set(1_700_000_000_000);
    const result = await service.set({ value: true, acknowledge: true }, 'local-desktop');
    expect(result).toEqual({ target: 'local', allowUnsandboxed: true, acknowledged: true });
    expect(rows()).toEqual([
      {
        target_key: 'local',
        allow_unsandboxed: 1,
        ack_at: 1_700_000_000_000,
        ack_source: 'guardrails',
      },
    ]);
    expect(covered.widened).toEqual([
      {
        table: 'unsandboxed_targets',
        key: 'local',
        op: 'insert',
        values: { allow_unsandboxed: 1, ack_at: 1_700_000_000_000, ack_source: 'guardrails' },
      },
    ]);
    // Each write lands on the `guardrails` topic of the change feed in the same transaction.
    expect(t.feed.head()).toBe(1);
    // Once acknowledged, the switch can go off and on again without a new acknowledgement.
    await service.set({ value: false }, 'local-desktop');
    await service.set({ value: true }, 'local-desktop');
    expect(service.get('local').allowUnsandboxed).toBe(true);
  });

  it('the effective mode is capped at auto-edit until the target is acknowledged', async () => {
    const { service } = targets();
    expect(service.modeCap('local')).toBe('auto-edit');
    await service.set({ value: true, acknowledge: true }, 'local-desktop');
    expect(service.modeCap('local')).toBeNull();
    // An active sandbox needs no acknowledgement.
    expect(targets({ local: 'active' }).service.modeCap('local')).toBeNull();
    expect(targets({ local: 'active' }).service.admitExecute('local')).toEqual({
      kind: 'sandboxed',
    });
  });

  it('L09 AC 65: acknowledging the local Windows target leaves an agentless host capped until it is acknowledged', async () => {
    const { service } = targets({
      platform: 'win32',
      local: 'unsandboxed',
      hosts: { [HOST]: 'unsandboxed' },
    });
    await service.set({ value: true, acknowledge: true }, 'local-desktop');
    expect(service.modeCap('local')).toBeNull();
    expect(service.modeCap(HOST)).toBe('auto-edit');
    await service.set({ value: true, acknowledge: true, hostId: HOST }, 'local-desktop');
    expect(service.modeCap(HOST)).toBeNull();
  });

  it('L09 AC 48: a host without any mechanism needs no switch, and one that fails does', async () => {
    const { service } = targets({ local: 'active', hosts: { [HOST]: 'unsandboxed' } });
    expect(service.admitExecute(HOST)).toEqual({ kind: 'unsandboxed' });
    expect(service.modeCap(HOST)).toBe('auto-edit');
    const failing = targets({ local: 'active', hosts: { [HOST]: 'unavailable' } }).service;
    expect(failing.admitExecute(HOST)).toEqual({
      kind: 'denied',
      reason: 'sandbox_unavailable',
      reasonKey: `reason.of.${HOST}`,
    });
    await failing.set({ value: true, acknowledge: true, hostId: HOST }, 'local-desktop');
    expect(failing.admitExecute(HOST)).toEqual({ kind: 'unsandboxed' });
    expect(failing.rows()).toMatchObject([
      { target: 'local' },
      { target: HOST, status: 'unavailable', reasonKey: `reason.of.${HOST}`, acknowledged: true },
    ]);
  });

  it('L09 AC 65: turning allowUnsandboxed off from a device succeeds, turning it on fails rpc.forbidden', async () => {
    const { service } = targets();
    await service.set({ value: true, acknowledge: true }, 'local-desktop');
    await expect(
      service.set(
        { value: true, acknowledge: true, hostId: HOST },
        'device:dev_01JM0CK0000000000000000001',
      ),
    ).rejects.toMatchObject({ code: 'rpc.forbidden' });
    const off = await service.set({ value: false }, 'device:dev_01JM0CK0000000000000000001');
    expect(off.allowUnsandboxed).toBe(false);
  });

  it('L09 AC 71: a fresh win32 database decides the local target as allowed without any row', () => {
    const { service } = targets({ platform: 'win32', local: 'unsandboxed' });
    expect(rows()).toEqual([]);
    expect(service.get('local')).toEqual({
      target: 'local',
      allowUnsandboxed: true,
      acknowledged: false,
    });
    expect(service.admitExecute('local')).toEqual({ kind: 'unsandboxed' });
    expect(service.modeCap('local')).toBe('auto-edit');
    // Only the local Windows target has that default.
    expect(targets({ platform: 'linux' }).service.get('local').allowUnsandboxed).toBe(false);
    expect(targets({ platform: 'win32' }).service.get(HOST).allowUnsandboxed).toBe(false);
  });

  it('L09 AC 71: turning it off while locked is a narrowing applied at once; turning it on fails vault.locked', async () => {
    const { service, covered } = targets({ platform: 'win32', local: 'unsandboxed' });
    covered.locked = true;
    const off = await service.set({ value: false }, 'local-desktop');
    expect(off.allowUnsandboxed).toBe(false);
    expect(covered.narrowed).toHaveLength(1);
    expect(service.admitExecute('local')).toMatchObject({ kind: 'denied' });
    await expect(
      service.set({ value: true, acknowledge: true }, 'local-desktop'),
    ).rejects.toMatchObject({
      code: 'vault.locked',
    });
    expect(service.get('local').allowUnsandboxed).toBe(false);
  });

  it('lists the guardrails.state sandbox rows: local first, then known hosts with a stored row', async () => {
    const { service } = targets({ hosts: { [HOST]: 'active' } });
    await service.set({ value: true, acknowledge: true, hostId: HOST }, 'local-desktop');
    t.db.conn
      .prepare('INSERT INTO unsandboxed_targets (target_key, allow_unsandboxed) VALUES (?, 0)')
      .run('hst_01JM0CK0000000000000000002');
    expect(service.rows()).toEqual([
      {
        target: 'local',
        status: 'unavailable',
        reasonKey: 'guardrails.sandbox.reason.bwrap_missing',
        allowUnsandboxed: false,
        acknowledged: false,
      },
      {
        target: HOST,
        status: 'active',
        reasonKey: null,
        allowUnsandboxed: true,
        acknowledged: true,
      },
    ]);
  });
});
