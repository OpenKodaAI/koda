import { createHash } from 'node:crypto';
import {
  linkSync,
  symlinkSync,
  realpathSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import { createInProcessClient, fakeHostBridge, openTestCore } from '../api/testing';
import { KodaError } from '../kernel';
import { tempDir, testKernel } from '../kernel/testing';
import { storageLayout } from './layout';
import type { FaultPoint, WipeParticipants } from './ports';
import { applyPendingReplacement } from './replace';
import { WIPE_PARTICIPANT_MAX_MS } from './wipe';
import { truncateResults } from './wipe';

let kernel: ReturnType<typeof testKernel>;
let data: ReturnType<typeof tempDir>;
let tmp: ReturnType<typeof tempDir>;
let calls: string[];

const participants = (): WipeParticipants => ({
  stopWork: () => void calls.push('stopWork'),
  removeVendorHooks: () => {
    calls.push('removeVendorHooks');
    return Promise.resolve([
      { step: 'revoke', target: 'hook:github', ok: false, errorKey: 'storage.wipe.hook_left' },
    ]);
  },
  mcpRevokeAll: () => {
    calls.push('mcpRevokeAll');
    return Promise.reject(new KodaError('core.no_host'));
  },
  integrationsRevokeAll: () => {
    calls.push('integrationsRevokeAll');
    return Promise.resolve([
      { step: 'revoke', target: 'acc_1', ok: true },
      {
        step: 'integrations',
        target: 'acc_2',
        ok: false,
        integrationId: 'github',
        errorKey: 'storage.wipe.hook_left',
        revokeUrl: 'https://github.com/settings/tokens',
      },
    ]);
  },
  devicesRevokeAll: () => {
    calls.push('devicesRevokeAll');
    return Promise.resolve([]);
  },
  hostsWipeRemoteData: () => {
    calls.push('hostsWipeRemoteData');
    return Promise.resolve([{ step: 'hosts', target: 'hst_1', ok: true }]);
  },
});

type Handlers = Parameters<typeof fakeHostBridge>[0];
function boot(
  options: { fault?: FaultPoint; participants?: WipeParticipants; handlers?: Handlers } = {},
) {
  const restarts: string[] = [];
  const bridge = fakeHostBridge({
    'os.confirm': () => ({ confirmed: true }),
    'loginItem.remove': () => ({ ok: true, method: 'test' }),
    'power.cancelAllWakes': () => ({ ok: true, removed: 2 }),
    ...options.handlers,
  });
  const t = openTestCore({}, data.path, {
    ports: { clock: kernel.clock, ids: kernel.ids, hostBridge: bridge },
    storage: {
      restart: { request: (reason) => restarts.push(reason) },
      participants: options.participants ?? participants(),
      ...(options.fault ? { fault: options.fault } : {}),
      secrets: {
        forget: () => void calls.push('vault.forget'),
        exportExcludedTables: () => [],
      },
      osTmpDir: tmp.path,
    },
  });
  return { t, client: createInProcessClient(t.core), bridge, restarts };
}

function meta(key: string): unknown {
  const conn = new Database(join(data.path, 'koda.db'), { readonly: true });
  try {
    const row = conn.prepare('select value from kernel_meta where key = ?').pluck().get(key);
    return typeof row === 'string' ? JSON.parse(row) : row;
  } finally {
    conn.close();
  }
}

beforeEach(() => {
  kernel = testKernel();
  data = tempDir();
  tmp = tempDir();
  calls = [];
});
afterEach(() => {
  data.cleanup();
  tmp.cleanup();
});

/** A data dir with a setting, owned files of several kinds, two logs and workspace files. */
function populated() {
  const a = boot();
  const ws = join(tmp.path, 'ws');
  a.t.core.settings.set('workspaceFolder', ws, 'system');
  a.t.core.settings.set('theme', 'dark', 'system');
  for (const dir of [
    'crash/outbox',
    'mcp/runtime',
    'runtimes/codex/isolated',
    'cache/agents/agt_1',
  ]) {
    mkdirSync(join(data.path, dir), { recursive: true });
    writeFileSync(join(data.path, dir, 'f'), 'x');
  }
  writeFileSync(join(data.path, 'logs', 'core-2025-12-30.log'), 'old');
  writeFileSync(join(data.path, 'logs', 'core-2026-01-01.log'), 'today');
  mkdirSync(join(ws, 'agents', 'scout'), { recursive: true });
  writeFileSync(join(ws, 'agents', 'scout', 'AGENT.md'), '# scout');
  return { ...a, ws };
}

describe('storage.wipe (L02 §5.11)', () => {
  it('L02 AC 14: fresh instance, only DB, lock and today’s log; ports in order; failure listed', async () => {
    const { t, client, ws, restarts } = populated();
    const instance = meta('instance.id');
    const epoch = meta('data.epoch');
    const { value } = await client.storage.wipe({ confirm: 'delete-all' });
    expect(restarts).toEqual(['wipe']);
    expect(calls).toEqual([
      'stopWork',
      'removeVendorHooks',
      'mcpRevokeAll',
      'integrationsRevokeAll',
      'devicesRevokeAll',
      'hostsWipeRemoteData',
      'vault.forget',
    ]);
    expect(value.results).toContainEqual({
      step: 'revoke',
      target: 'mcp',
      ok: false,
      errorKey: 'core.no_host',
    });
    expect(value.results).toContainEqual({
      step: 'revoke',
      target: 'hook:github',
      ok: false,
      errorKey: 'storage.wipe.hook_left',
    });
    const left = readdirSync(data.path).filter((n) => !/^koda\.(db|lock)/.test(n));
    expect(left.sort()).toEqual(['koda.replace.json', 'logs']);
    expect(value.results.filter((r) => r.target.startsWith('koda.'))).toEqual([
      { step: 'database', target: 'koda.db', ok: true },
    ]);
    expect(readdirSync(join(data.path, 'logs'))).toEqual(['core-2026-01-01.log']);
    expect(readFileSync(join(data.path, 'logs', 'core-2026-01-01.log'), 'utf8')).toBe('');
    expect(existsSync(join(ws, 'agents', 'scout', 'AGENT.md'))).toBe(true);
    t.close();

    const b = boot();
    expect(b.t.core.settings.get('theme')).toBeUndefined();
    // L26 AC 14: the fresh database has no launch-at-login value of its own.
    expect(b.t.core.settings.get('launchAtLogin')).toBeUndefined();
    b.t.close();
    expect(meta('instance.id')).not.toBe(instance);
    expect(meta('data.epoch')).not.toBe(epoch);
    const conn = new Database(join(data.path, 'koda.db'), { readonly: true });
    const event = conn
      .prepare("select payload from events where name = 'storage.wiped'")
      .pluck()
      .get() as string;
    conn.close();
    expect(JSON.parse(event)).toEqual({ results: value.results });
    expect(value.results).toContainEqual({
      step: 'integrations',
      target: 'acc_2',
      ok: false,
      integrationId: 'github',
      errorKey: 'storage.wipe.hook_left',
      revokeUrl: 'https://github.com/settings/tokens',
    });
  });

  it('L26 AC 14: alsoWorkspaceFiles deletes <workspace>/agents; no confirm token fails', async () => {
    const { t, client, ws } = populated();
    const missing = await client.storage
      .wipe({} as unknown as { confirm: 'delete-all' })
      .catch((e: unknown) => toKodaError(e));
    expect(missing).toMatchObject({ code: 'rpc.invalid_input' });
    expect(calls).toEqual([]);
    await client.storage.wipe({ confirm: 'delete-all', alsoWorkspaceFiles: true });
    expect(existsSync(join(ws, 'agents'))).toBe(false);
    t.close();
  });

  it('L02 AC 32: calls loginItem.remove and power.cancelAllWakes; deletes outbox and runtime', async () => {
    const { t, client, bridge } = populated();
    await client.storage.wipe({ confirm: 'delete-all' });
    const methods = bridge.calls.map((c) => c.method);
    expect(methods).toContain('loginItem.remove');
    expect(methods).toContain('power.cancelAllWakes');
    expect(existsSync(join(data.path, 'crash', 'outbox'))).toBe(false);
    expect(existsSync(join(data.path, 'mcp', 'runtime'))).toBe(false);
    expect(existsSync(join(data.path, 'runtimes'))).toBe(false);
    expect(calls.indexOf('removeVendorHooks')).toBeLessThan(calls.indexOf('mcpRevokeAll'));
    expect(calls.indexOf('removeVendorHooks')).toBeLessThan(calls.indexOf('integrationsRevokeAll'));
    t.close();
  });

  it.each([
    ['is deleted', () => ({ ok: true as const }), { ok: true }],
    [
      'that stays is told',
      () => {
        throw new KodaError('rpc.timeout');
      },
      { ok: false, errorKey: 'rpc.timeout' },
    ],
    ['of another system is in the database', () => ({ unsupported: true as const }), undefined],
  ])('L02 §5.11 step 7: the anchor in the Keychain %s', async (_, answer, outcome) => {
    const asked: string[] = [];
    const { t, client } = boot({
      handlers: {
        'vault.anchorDelete': ({ instanceId }) => {
          asked.push(instanceId);
          return answer();
        },
      },
    });
    const id = meta('instance.id');
    const { value } = await client.storage.wipe({ confirm: 'delete-all' });
    expect(asked).toEqual([id]);
    expect(value.results.find(({ target }) => target === 'vault.anchorDelete')).toEqual(
      outcome && { step: 'os', target: 'vault.anchorDelete', ...outcome },
    );
    t.close();
  });

  it('L02 AC 14: a device: principal fails rpc.forbidden and changes nothing', async () => {
    const { t } = populated();
    const device = createInProcessClient(t.core, 'device:dev_01JF0000000000000000000000');
    const error = await device.storage
      .wipe({ confirm: 'delete-all' })
      .catch((e: unknown) => toKodaError(e));
    expect(error).toMatchObject({ code: 'rpc.forbidden' });
    expect(calls).toEqual([]);
    expect(existsSync(join(data.path, 'crash', 'outbox', 'f'))).toBe(true);
    t.close();
  });

  it('L02 AC 14: results past 256 rows or 16 KiB keep failures first and end with a count', () => {
    const rows = Array.from({ length: 400 }, (_, i) => ({
      step: 'delete',
      target: `t${i}`,
      ok: i % 100 !== 0,
    }));
    const fitted = truncateResults(rows);
    expect(fitted.length).toBeLessThanOrEqual(256);
    expect(fitted.slice(0, 4).every((r) => !r.ok)).toBe(true);
    const last = fitted.at(-1);
    expect(last?.step).toBe('truncated');
    expect(Number(last?.target) + fitted.length - 1).toBe(400);
  });
});

describe('wipe crash safety (L02 §5.11; review M1 #9, #10)', () => {
  const storedWiped = () => {
    const conn = new Database(join(data.path, 'koda.db'), { readonly: true });
    const payload = conn
      .prepare("select payload from events where name = 'storage.wiped'")
      .pluck()
      .get() as string;
    conn.close();
    return (JSON.parse(payload) as { results: { step: string; target: string; ok: boolean }[] })
      .results;
  };

  it('L02 AC 14: a Core killed after the deletions but before the final marker still boots empty', async () => {
    const crash: FaultPoint = (point) => {
      if (point === 'wipe.afterDeletions') throw new KodaError('core.internal', { detail: point });
    };
    const a = boot({ fault: crash });
    a.t.core.settings.set('theme', 'dark', 'system');
    mkdirSync(join(data.path, 'crash', 'outbox'), { recursive: true });
    await a.client.storage.wipe({ confirm: 'delete-all' }).catch(() => undefined);
    a.t.close();
    // A path the killed wipe had not reached yet: the boot finishes the deletions.
    writeFileSync(join(data.path, 'late-file'), 'x');
    mkdirSync(join(profile(), 'runtime'), { recursive: true });
    const b = boot();
    expect(b.t.core.settings.get('theme')).toBeUndefined();
    b.t.close();
    expect(existsSync(join(data.path, 'late-file'))).toBe(false);
    expect(existsSync(profile())).toBe(false);
    expect(storedWiped()).toContainEqual(
      expect.objectContaining({ step: 'wipe', target: 'interrupted', ok: false }),
    );
  });

  it('a wipe marker whose results fail the schema still deletes the database', () => {
    const layout = storageLayout(data.path);
    writeFileSync(layout.db, 'old database');
    writeFileSync(
      layout.replaceMarker,
      JSON.stringify({
        op: 'wipe',
        results: [{ step: 'os', target: 'x', ok: true }, { step: 7 }, 'junk'],
      }),
    );
    expect(applyPendingReplacement(layout)).toEqual([{ step: 'os', target: 'x', ok: true }]);
    expect(existsSync(layout.db)).toBe(false);
  });

  it('participant rows are validated, and a participant that never answers is cut off', async () => {
    const a = boot({
      participants: {
        removeVendorHooks: () =>
          Promise.resolve([{ step: 'revoke', target: 'x'.repeat(10_000), ok: true }] as unknown as {
            step: string;
            target: string;
            ok: boolean;
          }[]),
        mcpRevokeAll: () => new Promise(() => undefined),
      },
    });
    const wipe = a.client.storage.wipe({ confirm: 'delete-all' });
    for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
    kernel.clock.advance(WIPE_PARTICIPANT_MAX_MS);
    const { value } = await wipe;
    expect(value.results).toContainEqual({
      step: 'revoke',
      target: 'vendor-hooks',
      ok: false,
      errorKey: 'core.internal',
    });
    expect(value.results).toContainEqual({
      step: 'revoke',
      target: 'mcp',
      ok: false,
      errorKey: 'rpc.timeout',
    });
    a.t.close();
    const b = boot();
    b.t.close();
    expect(storedWiped()).toEqual(value.results);
  });
});

it('L02 AC 32: measures the isolated profile and removes only that root after asynchronous shutdown', async () => {
  const a = boot({
    participants: {
      async stopWork() {
        await Promise.resolve();
        calls.push('stopped');
      },
      mcpRevokeAll: async () => {
        calls.push('revoke');
        return [];
      },
    },
  });
  try {
    const root = profile();
    await expect(a.client.storage.stats({})).resolves.toMatchObject({
      mcpBytes: 0,
      runtimeBytes: 0,
    });
    mkdirSync(join(root, 'runtime'), { recursive: true });
    writeFileSync(join(root, 'runtime', 'node'), '123');
    writeFileSync(join(root, 'package'), '45');
    const sibling = join(root, '..', 'another-profile');
    writeFileSync(sibling, 'keep');
    await expect(a.client.storage.stats({})).resolves.toMatchObject({
      mcpBytes: 5,
      runtimeBytes: 3,
    });
    await a.client.storage.wipe({ confirm: 'delete-all' });
    expect(calls.slice(0, 2)).toEqual(['stopped', 'revoke']);
    expect(existsSync(root)).toBe(false);
    expect(readFileSync(sibling, 'utf8')).toBe('keep');
  } finally {
    a.t.close();
  }
});

it('L02 AC 32: redirected MCP base cannot redirect measurement or a wipe', async () => {
  const a = boot();
  try {
    const root = profile();
    const victim = join(tmp.path, 'unrelated');
    mkdirSync(join(victim, basename(root)), { recursive: true });
    const sentinel = join(victim, basename(root), 'keep');
    writeFileSync(sentinel, 'keep');
    symlinkSync(victim, dirname(root), 'junction');
    await expect(a.client.storage.stats({})).resolves.toMatchObject({
      mcpBytes: null,
      runtimeBytes: null,
    });
    const { value } = await a.client.storage.wipe({ confirm: 'delete-all' });
    expect(value.results).toContainEqual(
      expect.objectContaining({ step: 'delete', target: 'mcp-root', ok: false }),
    );
    expect(readFileSync(sentinel, 'utf8')).toBe('keep');
  } finally {
    a.t.close();
  }
});

function profile() {
  return join(
    realpathSync.native(tmp.path),
    'koda-mcp',
    createHash('sha256').update(realpathSync.native(data.path)).digest('hex'),
  );
}

it('L02 AC 32: rejected shutdown is reported before best-effort revocation', async () => {
  const a = boot({
    participants: {
      stopWork: async () => {
        throw new KodaError('core.no_host');
      },
      mcpRevokeAll: async () => {
        calls.push('revoke');
        return [];
      },
    },
  });
  try {
    const { value } = await a.client.storage.wipe({ confirm: 'delete-all' });
    expect(value.results).toContainEqual({
      step: 'stop',
      target: 'work',
      ok: false,
      errorKey: 'core.no_host',
    });
    expect(calls.filter((c) => c === 'revoke')).toHaveLength(1);
  } finally {
    a.t.close();
  }
});

it('L02 AC 32: a linked log for today cannot truncate an external file during wipe', async () => {
  const a = boot();
  try {
    const file = join(tmp.path, 'retained.log');
    writeFileSync(file, 'keep');
    linkSync(file, join(data.path, 'logs', 'mcp-2026-01-01.log'));
    await a.client.storage.wipe({ confirm: 'delete-all' });
    expect(readFileSync(file, 'utf8')).toBe('keep');
  } finally {
    a.t.close();
  }
});
