import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { migratedTestDb, seedToolRun } from '../../db/testing';
import type { ExternalStart } from '../../runtimes';
import { roleAdapterPorts } from './m6-role-call';
import { roleFixture } from './m6-role-call-fixture';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanups.splice(0).reverse()) close();
});
function setup() {
  const t = migratedTestDb();
  cleanups.push(() => t.close());
  const h = roleFixture(t, seedToolRun(t));
  cleanups.push(h.close);
  const call = () => h.roles.oneShot(h.request, h.scope());
  return { ...h, t, call };
}
const blocked = { code: 'runtime.blocked_by_policy' };

it('L05 AC 44: a copied start retains only the exact private grant, with no bridge or resume', async () => {
  const h = setup();
  const regular = { launch: vi.fn(async () => null), scratch: vi.fn(async () => null) };
  const ports = roleAdapterPorts(h.roles, regular);
  const installed = vi.spyOn(h.installs, 'launch');
  let captured!: ExternalStart;
  h.adapter.oneShot = async (input) => {
    await expect(ports.oneShotStart('codex', { ...input })).rejects.toMatchObject(blocked);
    const start = await ports.oneShotStart('codex', input);
    captured = start;
    await expect(ports.oneShotStart('codex', input)).rejects.toMatchObject(blocked);
    await expect(ports.launch('codex', start)).rejects.toMatchObject(blocked);
    await ports.scratch(start);
    for (const changes of [
      { permissionMode: 'full-access' as const },
      { permissionMode: 'ask' as const },
      { bridge: { url: 'test', tokenFile: null } },
      { resumeExternalId: 'session' },
      { credentialId: h.key },
      { model: { slug: 'another', effort: null } },
      { cwd: h.t.dir },
      { drive: 'ssh-channel' as const },
      { agentId: 'other' },
      { sessionId: 'other' },
      { instructions: 'other' },
      { signal: new AbortController().signal },
      { workspace: h.deps.workspace(h.t.dir) },
      { hostId: 'other' },
    ]) {
      await expect(ports.launch('codex', { ...start, ...changes })).rejects.toMatchObject(blocked);
    }
    await expect(ports.launch('copilot', start)).rejects.toMatchObject(blocked);
    expect(installed).not.toHaveBeenCalled();
    expect(await ports.launch('codex', { ...start })).toMatchObject({
      fullAccessAuthorized: false,
    });
    return { text: 'Summary', usage: null };
  };
  expect(await h.call()).toMatchObject({ text: 'Summary' });
  await expect(ports.launch('codex', captured)).rejects.toMatchObject(blocked);
  await expect(ports.scratch(captured)).rejects.toMatchObject(blocked);
  expect(regular.launch).not.toHaveBeenCalled();
  expect(regular.scratch).not.toHaveBeenCalled();
  const ordinary = {
    ...captured,
    sessionId: 'ordinary',
    signal: new AbortController().signal,
    workspace: h.deps.workspace(h.t.dir),
  };
  await ports.launch('codex', ordinary);
  await ports.scratch(ordinary);
  expect(regular.launch).toHaveBeenCalledOnce();
  expect(regular.scratch).toHaveBeenCalledOnce();
  expect(h.released).toEqual([captured.sessionId]);
});

it.each(['revoked', 'receipt', 'budget', 'full access', 'deleting agent'] as const)(
  'L05 §5.13: rechecks authority after preparing the second launch (%s)',
  async (reason) => {
    const h = setup();
    const launch = h.installs.launch;
    let count = 0;
    h.installs.launch = async (kind, start) => {
      const receipt = await launch(kind, start);
      if (++count === 2) {
        if (reason === 'revoked') h.facts.revision = 'B';
        if (reason === 'receipt') receipt.credentialId = h.key;
        if (reason === 'budget') h.state.over = true;
        if (reason === 'deleting agent') h.conn.exec("UPDATE agents SET state='deleting'");
        if (reason === 'full access') receipt.fullAccessAuthorized = true;
      }
      return receipt;
    };
    await expect(h.call()).rejects.toMatchObject({
      code: reason === 'budget' ? 'guardrail.denied' : blocked.code,
    });
    expect(count).toBe(2);
    expect(h.rows()).toEqual([expect.objectContaining({ status: 'error', calls: null })]);
    expect(h.scratches.some(existsSync)).toBe(false);
    expect(h.released).toHaveLength(1);
  },
);

it('L05 AC 33: rejects a nonempty working directory before the peer receives a prompt', async () => {
  const h = setup();
  const create = h.deps.scratch;
  let visible: number | undefined;
  h.deps.scratch = async (root) => {
    const scratch = await create(root);
    writeFileSync(join(scratch.dir, '.hidden'), 'test');
    writeFileSync(join(scratch.dir, '.gitignore'), '.hidden\n.gitignore\n');
    const page = await h.deps
      .workspace(scratch.dir)
      .listDir(scratch.dir, { depth: 1, hidden: true, limit: 1 });
    visible = page.items.length;
    return scratch;
  };
  const run = vi.spyOn(h.adapter, 'oneShot');
  await expect(h.call()).rejects.toMatchObject({ code: 'runtime.protocol_error' });
  expect(visible).toBe(0);
  expect(run).not.toHaveBeenCalled();
  expect(h.rows()).toEqual([]);
});

it('L05 AC 33: a stalled preflight consumes the same deadline as the child and cannot launch late', async () => {
  const h = setup();
  let resume!: () => void;
  h.installs.prepare = async () =>
    new Promise((resolve) => {
      resume = () => resolve(h.facts);
    });
  const pending = h.call();
  h.t.clock.advance(60_000);
  await expect(pending).rejects.toMatchObject({ code: 'runtime.start_timeout' });
  resume();
  await Promise.resolve();
  expect(h.scratches).toEqual([]);
  expect(h.rows()).toEqual([]);
  expect(h.listeners.size).toBe(0);
});

it('L05 AC 33: closes scratch that finishes opening after the deadline', async () => {
  const h = setup();
  const create = h.deps.scratch;
  let resume!: () => void;
  const pendingScratch = new Promise<void>((resolve) => {
    resume = resolve;
  });
  h.deps.scratch = async (root) => {
    const scratch = await create(root);
    await pendingScratch;
    return scratch;
  };
  const invoke = vi.spyOn(h.adapter, 'oneShot');
  const pending = h.call();
  await vi.waitFor(() => expect(h.scratches).toHaveLength(1));
  h.t.clock.advance(60_000);
  await expect(pending).rejects.toMatchObject({ code: 'runtime.start_timeout' });
  resume();
  await vi.waitFor(() => expect(h.scratches.some(existsSync)).toBe(false));
  expect(invoke).not.toHaveBeenCalled();
  expect(h.listeners.size).toBe(0);
  expect(h.rows()).toEqual([]);
});

it('L09 §5.16: active kill and caller abort cut the pending job without a retry', async () => {
  const h = setup();
  const invoke = vi
    .spyOn(h.adapter, 'oneShot')
    .mockImplementation(async () => new Promise(() => {}));
  const controller = new AbortController();
  const first = h.roles.oneShot({ ...h.request, signal: controller.signal }, h.scope());
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
  controller.abort();
  await expect(first).rejects.toMatchObject({ code: 'rpc.cancelled' });
  const next = h.call();
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
  h.kill();
  await expect(next).rejects.toMatchObject({ code: 'guardrail.killed' });
  await expect(h.call()).rejects.toMatchObject({ code: 'guardrail.killed' });
  expect(h.rows()).toHaveLength(2);
  expect(h.listeners.size).toBe(0);
  expect(h.released).toHaveLength(2);
  expect(h.scratches.some(existsSync)).toBe(false);
});

it('L05 AC 33: rejects tool output, empty text and private values without propagating diagnostics', async () => {
  const h = setup();
  const tool = { text: 'unexpected', usage: { inputTokens: 7 }, tool: { name: 'read' } };
  const peer = vi
    .spyOn(h.adapter, 'oneShot')
    .mockResolvedValueOnce(tool)
    .mockResolvedValueOnce({ text: ' ', usage: null })
    .mockResolvedValueOnce({ text: 'private marker', usage: null })
    .mockRejectedValueOnce(new Error('private marker'));
  await expect(
    h.roles.oneShot({ ...h.request, prompt: 'private marker' }, h.scope()),
  ).rejects.toMatchObject(blocked);
  expect(peer).not.toHaveBeenCalled();
  for (const code of [
    'runtime.protocol_error',
    'runtime.protocol_error',
    blocked.code,
    'runtime.protocol_error',
  ]) {
    const error = await h.call().catch((e) => e);
    expect(error).toMatchObject({ code });
    expect(JSON.stringify(error)).not.toContain('private marker');
  }
  expect(h.rows()[0]).toMatchObject({ status: 'error', input_tokens: 7 });
  expect(h.released).toHaveLength(4);
  expect(h.scratches.some(existsSync)).toBe(false);
});
