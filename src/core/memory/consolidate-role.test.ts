import { afterEach, expect, it, vi } from 'vitest';
import { createKernelMeta } from '../db';
import { migratedTestDb, seedToolRun } from '../db/testing';
import type { ResolvedRole } from '../model-policy';
import type { MemoryDeps } from './ports';
import { memoryFixture, caller } from './testing';
import { consolidation } from './consolidate';
import { createLibrary } from './library';
import { insert, replaceText } from './mutations';

const end: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const f of end.splice(0).reverse()) await f();
});

function setup() {
  const t = migratedTestDb();
  const run = seedToolRun(t);
  const { agentId } = run;
  const { d } = memoryFixture(t, run, end);
  const modelId = t.ids.next('prv') + ':shared';
  const credentialId = t.ids.next('crd');
  const state = { revision: 'A', enabled: true };
  const role = (): ResolvedRole => ({
    modelId,
    runtime: 'codex',
    cli: { credentialId, installation: 'codex', revision: state.revision },
  });
  t.db.conn.prepare('UPDATE agents SET model_id=?').run(modelId);
  d.policy = { resolveRole: () => (state.enabled ? role() : null) };
  const oneShot = vi.fn<ReturnType<NonNullable<MemoryDeps['roleCalls']>>['oneShot']>(async () => ({
    text: 'keep-all',
    usage: null,
  }));
  const permit = vi.fn<MemoryDeps['permit']>(async () => true);
  d.permit = permit;
  d.roleCalls = () => ({ oneShot });
  const jobs = consolidation(d);
  end.push(jobs.close);
  const seed = (count = 50, topic = (i: number) => (i < 4 ? 'topic ' + (i % 2) : t.ids.ulid())) =>
    t.db.write((tx) =>
      Array.from(
        { length: count },
        (_, i) =>
          insert(
            d,
            tx,
            {
              owner: agentId,
              source: 'agent',
              pending: false,
              tainted: false,
              pin: false,
              kind: 'fact',
              title: topic(i),
              content: 'version ' + t.ids.ulid(),
            },
            'system',
          ).row,
      ),
    );
  const execute = async () => (await jobs.now(agentId)).value;
  const success = {
    text: JSON.stringify({ title: 'Merged', content: 'Combined', kind: 'fact' }),
    usage: null,
  };
  return {
    t,
    d,
    agentId,
    modelId,
    state,
    role,
    oneShot,
    permit,
    execute,
    seed,
    success,
    lib: createLibrary(d),
  };
}

it('L11 AC 11, L05 §5.13: after a partial 50 to 49 window only the failed group retries, after rebuilding the job', async () => {
  const h = setup();
  const rows = h.seed();
  h.oneShot
    .mockResolvedValueOnce({ text: 'invalid', usage: null })
    .mockResolvedValueOnce(h.success);
  expect(await h.execute()).toEqual({ merged: 1, removed: 1 });
  expect(h.t.db.conn.prepare('SELECT count(*) FROM memories').pluck().get()).toBe(49);
  const [input, scope] = h.oneShot.mock.calls[0]!;
  expect(input).toMatchObject({
    purpose: 'memory-consolidation',
    attribution: { agentId: h.agentId },
    modelId: h.modelId,
  });
  expect(scope).toMatchObject({ role: h.role(), forModelId: h.modelId });
  expect(h.permit).toHaveBeenCalledWith(h.modelId, h.agentId, expect.any(Number), h.role());
  const marker = h.d.meta.get('memory.pendingConsolidation.' + h.agentId);
  expect(marker).toEqual([[rows[3]!, rows[1]!].map((row) => [row.seq, row.updated_at, 0])]);
  h.t.clock.advance(100);
  h.seed(50, (i) => 'next ' + (i % 25));
  const later = consolidation({ ...h.d, meta: createKernelMeta(h.t) });
  end.push(later.close);
  expect((await later.now(h.agentId)).value).toEqual({ merged: 0, removed: 0 });
  expect(h.oneShot).toHaveBeenCalledTimes(3);
  expect(h.oneShot.mock.calls[2]?.[0].prompt).toBe(input.prompt);
  expect(h.d.net.oneShot).not.toHaveBeenCalled();
  await h.execute();
  expect(h.oneShot).toHaveBeenCalledTimes(23);
  expect(h.oneShot.mock.calls[3]?.[0].prompt).toContain('next');
});

it.each(['delete', 'edit', 'agent edit', 'pin'] as const)(
  'L11 AC 11: %s before retry drops the affected group without joining unrelated notes',
  async (change) => {
    const h = setup();
    const rows = h.seed();
    h.oneShot
      .mockRejectedValueOnce(new Error('timeout'))
      .mockRejectedValueOnce(new Error('timeout'));
    await h.execute();
    const id = rows[3]!.id;
    if (change === 'delete') await h.lib.delete({ ids: [id] }, caller);
    if (change === 'edit')
      await h.lib.update({ id, patch: { content: 'edited in the same millisecond' } }, caller);
    if (change === 'agent edit') {
      const row = rows[3]!;
      h.t.db.write((tx) =>
        replaceText(
          h.d,
          tx,
          row,
          { kind: row.kind, title: row.title, content: 'changed' },
          'agent',
        ),
      );
      expect(
        h.t.db.conn.prepare('select source,updated_at from memories where id=?').get(id),
      ).toEqual({ source: 'agent', updated_at: row.updated_at });
    }
    if (change === 'pin') await h.lib.update({ id, patch: { pinned: true } }, caller);
    await h.execute();
    expect(h.oneShot).toHaveBeenCalledTimes(3);
    expect(h.oneShot.mock.calls[2]?.[0].prompt).toBe(h.oneShot.mock.calls[1]?.[0].prompt);
    await h.execute();
    expect(h.oneShot).toHaveBeenCalledTimes(3);
  },
);

it('L11 AC 11: a same-tick case change keeps the search hash but invalidates the response', async () => {
  const h = setup();
  const row = h.seed()[3]!;
  h.oneShot.mockImplementationOnce(async () => {
    h.t.db.write((tx) =>
      replaceText(
        h.d,
        tx,
        row,
        { kind: row.kind, title: row.title, content: row.content.toUpperCase() },
        'agent',
      ),
    );
    expect(
      h.t.db.conn.prepare('select content_hash,updated_at from memories where id=?').get(row.id),
    ).toEqual({ content_hash: row.content_hash, updated_at: row.updated_at });
    return h.success;
  });
  expect(await h.execute()).toEqual({ merged: 0, removed: 0 });
  expect((await h.lib.get({ id: row.id }, caller)).content).toBe(row.content.toUpperCase());
  await h.execute();
  expect(h.oneShot).toHaveBeenCalledTimes(2);
});

it('L11 AC 11: whole retry groups keep the original eight-entry boundary', async () => {
  const h = setup();
  h.seed(50, () => 'shared topic');
  h.oneShot
    .mockRejectedValueOnce(new Error('timed out'))
    .mockRejectedValueOnce(new Error('timed out'));
  await h.execute();
  expect(h.oneShot.mock.calls.map(([input]) => JSON.parse(input.prompt).length)).toEqual([
    8, 8, 8, 8, 8, 8, 2,
  ]);
  await h.execute();
  const prompts = h.oneShot.mock.calls.map(([input]) => input.prompt);
  expect(prompts.slice(7)).toEqual(prompts.slice(0, 2));
});

it('L11 AC 36: rechecks login, budget, memory opt-in and eligibility before dispatch and merge', async () => {
  const h = setup();
  h.seed();
  h.permit
    .mockImplementationOnce(async () => {
      h.state.revision = 'B';
      return true;
    })
    .mockResolvedValueOnce(false);
  await h.execute();
  expect(h.oneShot).not.toHaveBeenCalled();
  h.oneShot.mockImplementationOnce(async (_, scope) => {
    expect(scope.current()).toBe(true);
    h.t.db.conn.exec('UPDATE agents SET memory_enabled=0');
    expect(scope.current()).toBe(false);
    return h.success;
  });
  expect(await h.execute()).toEqual({ merged: 0, removed: 0 });
  expect(h.oneShot).toHaveBeenCalledTimes(1);
  expect(h.d.net.oneShot).not.toHaveBeenCalled();
  h.t.db.conn.exec('UPDATE agents SET memory_enabled=1');
  h.d.settings.set('memory.consolidation', false, 'local-desktop');
  await h.execute();
  expect(h.oneShot).toHaveBeenCalledTimes(1);
  h.d.settings.set('memory.consolidation', true, 'local-desktop');
  await h.execute();
  expect(h.oneShot).toHaveBeenCalledTimes(3);
  expect(h.oneShot.mock.calls[2]?.[1].role.cli?.revision).toBe('B');
});

it('L11 AC 36: a CLI login with no bridge to role calls, disabled roles or secret notes never uses native', async () => {
  const h = setup();
  h.seed();
  const calls = h.d.roleCalls!;
  delete h.d.roleCalls;
  await h.execute();
  h.d.roleCalls = calls;
  h.state.enabled = false;
  await h.execute();
  h.state.enabled = true;
  h.d.redactor.containsSecret = () => true;
  await h.execute();
  expect(h.permit).not.toHaveBeenCalled();
  expect(h.oneShot).not.toHaveBeenCalled();
  expect(h.d.net.oneShot).not.toHaveBeenCalled();
});
