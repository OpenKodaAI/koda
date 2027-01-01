import { describe, expect, it } from 'vitest';
import {
  META_DEFAULTS,
  capabilities,
  defineAccessFor,
  defineScopeFor,
  isAtLeastAsStrict,
  isScopeAtLeast,
  procedureMeta,
  resolveMeta,
  type ProcedureMeta,
} from './meta';
import { l01Meta, meta } from './rpc/meta';
import { isValidTopic } from './topics';

const all: Record<string, ProcedureMeta> = meta;

describe('procedure metadata (L01 §3.2)', () => {
  it('gives every non-local-only procedure a device scope (L01 §10.10)', () => {
    for (const [path, m] of Object.entries(all)) {
      if (m.access !== 'local-only')
        expect(m.scope, path).toMatch(/^(read|chat|approve|manage|observe)$/);
    }
  });

  it('tags the frozen subset and the draining controls', () => {
    expect(l01Meta['system.v1.version'].frozen).toBe('system.v1');
    expect(l01Meta['system.v1.metrics'].frozen).toBe('system.v1');
    expect(resolveMeta(l01Meta['streams.ack'])).toMatchObject({
      idempotent: true,
      allowedWhileDraining: true,
      sensitive: false,
      ownsIdempotencyKey: false,
    });
    expect(resolveMeta(l01Meta['streams.cancel']).allowedWhileDraining).toBe(true);
    expect(resolveMeta(l01Meta['system.leaveSafeMode']).access).toBe('local-only');
  });

  it('applies the defaults of the L01 §3.2 table', () => {
    const query = resolveMeta({ kind: 'query', access: 'local-only', since: '0.2' });
    expect(query).toMatchObject({
      scope: null,
      accessFor: null,
      scopeFor: null,
      idempotent: true,
      sensitive: false,
      ownsIdempotencyKey: false,
      heavy: false,
      allowedWhileDraining: false,
      allowedAtCriticalDisk: false,
      nativeConfirm: false,
      maxInputBytes: META_DEFAULTS.maxInputBytes,
      timeoutMs: 30_000,
      frozen: null,
      principals: [],
    });
    expect(query.topics({})).toEqual([]);
    const command = resolveMeta({
      kind: 'command',
      access: 'remote-allowed',
      scope: 'manage',
      since: '0.2',
    });
    expect(command).toMatchObject({ idempotent: false, timeoutMs: 60_000, scope: 'manage' });
    const stream = resolveMeta({
      kind: 'stream',
      access: 'remote-allowed',
      scope: 'read',
      since: '0.2',
    });
    expect(stream.timeoutMs).toBeNull();
    expect(META_DEFAULTS.maxInputBytes).toBe(1024 * 1024);
  });

  it('orders access strictness local-only > remote-with-approval > remote-allowed', () => {
    expect(isAtLeastAsStrict('local-only', 'remote-allowed')).toBe(true);
    expect(isAtLeastAsStrict('remote-with-approval', 'remote-allowed')).toBe(true);
    expect(isAtLeastAsStrict('remote-allowed', 'remote-allowed')).toBe(true);
    expect(isAtLeastAsStrict('remote-allowed', 'remote-with-approval')).toBe(false);
    expect(isAtLeastAsStrict('remote-with-approval', 'local-only')).toBe(false);
  });

  it('types accessFor and topics functions with their parsed input', () => {
    const accessFor = defineAccessFor<{ mode: string }, { mode: string }>((input, stored) =>
      input.mode > stored.mode ? 'local-only' : 'remote-allowed',
    );
    expect(accessFor({ mode: 'b' }, { mode: 'a' }, 'device:dev_x')).toBe('local-only');
    expect(accessFor({ mode: 'a' }, { mode: 'b' }, 'device:dev_x')).toBe('remote-allowed');
    for (const m of Object.values(all)) {
      for (const topic of resolveMeta(m).topics({})) expect(isValidTopic(topic)).toBe(true);
    }
  });

  it('types scopeFor with its parsed input; a scopeFor keeps its scope or asks for manage', () => {
    const scopeFor = defineScopeFor<{ key: string }>(({ key }) =>
      key.startsWith('ui.') ? 'read' : 'manage',
    );
    expect(scopeFor({ key: 'ui.theme' }, 'device:dev_x')).toBe('read');
    expect(scopeFor({ key: 'agents.max' }, 'device:dev_x')).toBe('manage');
    expect(isScopeAtLeast('manage', 'read')).toBe(true);
    expect(isScopeAtLeast('read', 'read')).toBe(true);
    expect(isScopeAtLeast('read', 'manage')).toBe(false);
    for (const [path, m] of Object.entries(all)) {
      if (m.scopeFor) expect(m.scope, path).toBeDefined();
    }
  });

  it('puts the critical-disk and native-confirm flags on commands only', () => {
    for (const [path, m] of Object.entries(all)) {
      if (m.allowedAtCriticalDisk || m.nativeConfirm) expect(m.kind, path).toBe('command');
      // A procedure that waits for a native answer must outlive the user's reading time.
      if (m.nativeConfirm) expect(resolveMeta(m).timeoutMs, path).toBe(600_000);
    }
  });

  it('advertises every procedure as a capability and looks metadata up by own path only', () => {
    expect(capabilities()).toContain('system.boot@0.1');
    expect(capabilities()).toContain('streams.ack@0.2');
    expect(capabilities()).toHaveLength(Object.keys(meta).length);
    expect(procedureMeta('system.info')?.access).toBe('local-only');
    expect(procedureMeta('system.hello')?.access).toBe('remote-allowed');
    expect(procedureMeta('toString')).toBeUndefined();
  });
});
