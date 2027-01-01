import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { WriteTx } from '../db';
import { createAgents } from './agents';
import { KodaError } from '../kernel';
import { DEVICE, LOCAL, agentsHarness, validForm, type AgentsHarness } from './testing';

let h: AgentsHarness;
afterEach(() => h.close());

async function codeOf(call: Promise<unknown> | (() => unknown)): Promise<string> {
  try {
    await (typeof call === 'function' ? call() : call);
    return 'ok';
  } catch (error) {
    return error instanceof KodaError ? error.code : String(error);
  }
}

async function newAgent(name: string) {
  return (await h.service.create({ form: validForm({ name }) }, LOCAL)).value;
}

const lead = () => h.settings.get('workspace.leadAgentId') ?? null;
const eventNames = () =>
  h.db.conn.prepare('select name from events order by seq').pluck().all() as string[];

describe('lifecycle (L10 §4.1)', () => {
  it('pauses and resumes; any other move is agent.invalid_transition', async () => {
    h = agentsHarness();
    const { id } = await newAgent('Rune');
    expect(await codeOf(() => h.service.resume({ id }, LOCAL))).toBe('agent.invalid_transition');
    const paused = await h.service.pause({ id }, LOCAL);
    expect(paused.value).toMatchObject({ state: 'paused', mood: 'sleeping', rev: 2 });
    expect(await codeOf(() => h.service.pause({ id }, LOCAL))).toBe('agent.invalid_transition');
    expect((await h.service.resume({ id }, LOCAL)).value.state).toBe('active');
    expect(eventNames()).toEqual(['agent.created', 'agent.paused', 'agent.resumed']);
  });

  it('archives (busy unless cancelRuns) and unarchives to the state it had', async () => {
    h = agentsHarness();
    await newAgent('Lead');
    const { id } = await newAgent('Rune');
    await h.service.pause({ id }, LOCAL);
    h.activeRuns.set(id, 1);
    expect(await codeOf(h.service.archive({ id }, LOCAL))).toBe('agent.busy');
    const archived = await h.service.archive({ id, cancelRuns: true }, LOCAL);
    expect(h.cancelled).toEqual([id]);
    expect(archived.value.state).toBe('archived');
    expect(
      (await h.service.list({ state: 'active', limit: 200 }, 'local-desktop')).items,
    ).toHaveLength(1);
    expect(
      (await h.service.list({ state: 'archived', limit: 200 }, 'local-desktop')).items,
    ).toHaveLength(1);
    expect(await codeOf(h.service.archive({ id }, LOCAL))).toBe('agent.invalid_transition');
    expect((await h.service.unarchive({ id }, LOCAL)).value.state).toBe('paused');
  });

  it('L10 AC 25: the first agent becomes the lead; archiving or deleting it is agent.is_lead while others exist; the last one clears it', async () => {
    h = agentsHarness();
    const first = await newAgent('Nova');
    const second = await newAgent('Rune');
    expect(lead()).toBe(first.id);
    expect(await codeOf(h.service.archive({ id: first.id }, LOCAL))).toBe('agent.is_lead');
    expect(await codeOf(h.service.delete({ id: first.id, confirmName: 'Nova' }, LOCAL))).toBe(
      'agent.is_lead',
    );
    await h.service.delete({ id: second.id, confirmName: 'Rune' }, LOCAL);
    await h.service.archive({ id: first.id }, LOCAL);
    expect(lead()).toBeNull();
    // While null, the next agent created becomes the lead.
    const third = await newAgent('Ada');
    expect(lead()).toBe(third.id);
    await h.service.delete({ id: third.id, confirmName: 'Ada' }, LOCAL);
    expect(lead()).toBeNull();
  });

  it('L10 §5.11: archiving or deleting an agent clears a stored lead that names no live agent', async () => {
    h = agentsHarness();
    await newAgent('Nova');
    const rune = await newAgent('Rune');
    const sam = await newAgent('Sam');
    h.settings.set('workspace.leadAgentId', 'agt_01JF0000000000000000000ZZZ', 'local-desktop');
    await h.service.archive({ id: rune.id }, LOCAL);
    expect(lead()).toBeNull();
    h.settings.set('workspace.leadAgentId', rune.id, 'local-desktop'); // archived
    await h.service.delete({ id: sam.id, confirmName: 'Sam' }, LOCAL);
    expect(lead()).toBeNull();
  });

  it('L10 AC 10: delete with a wrong confirmName is agent.confirm_mismatch (trimmed, case-sensitive)', async () => {
    h = agentsHarness();
    const { id } = await newAgent('Rune');
    expect(await codeOf(h.service.delete({ id, confirmName: 'rune' }, LOCAL))).toBe(
      'agent.confirm_mismatch',
    );
    expect(await codeOf(h.service.delete({ id, confirmName: ' Rune ' }, LOCAL))).toBe('ok');
    expect(await codeOf(() => h.service.get({ id }))).toBe('agent.not_found');
  });

  it('deletes with the M1 cascade: DM, tombstone, agent.deleted, name free again', async () => {
    h = agentsHarness();
    const { id } = await newAgent('Rune');
    await h.service.delete({ id, confirmName: 'Rune' }, DEVICE);
    expect(h.deletedDms).toEqual([id]);
    expect(h.agents.directory.tombstone(id)).toMatchObject({ id, name: 'Rune' });
    expect(eventNames()).toContain('agent.deleted');
    expect(h.db.conn.prepare('select count(*) from agent_instruction_versions').pluck().get()).toBe(
      0,
    );
    expect((await newAgent('Rune')).name).toBe('Rune');
  });

  it('resumes an interrupted delete cascade at boot (§6)', async () => {
    h = agentsHarness();
    const { id } = await newAgent('Rune');
    h.db.write(() =>
      h.db.conn.prepare("update agents set state = 'deleting' where id = ?").run(id),
    );
    expect(h.agents.directory.get(id)).toBeNull();
    await h.restart().recover();
    expect(h.db.conn.prepare('select count(*) from agents').pluck().get()).toBe(0);
    expect(h.agents.directory.tombstone(id)).not.toBeNull();
  });

  it('a failing cascade at boot does not stop the next one', async () => {
    h = agentsHarness();
    const a = await newAgent('Ada');
    const b = await newAgent('Bob');
    h.db.write(() =>
      h.db.conn.prepare("update agents set state = 'deleting' where id in (?, ?)").run(a.id, b.id),
    );
    const failing = h.deps.conversations.deleteDms;
    h.deps.conversations.deleteDms = (id) => {
      if (id === a.id) throw new Error('dm store unavailable');
      return failing(id);
    };
    await h.restart().recover();
    expect(h.agents.directory.tombstone(b.id)).not.toBeNull();
    expect(h.agents.directory.tombstone(a.id)).toBeNull();
  });

  it('creates a missing output folder at boot when its parent exists (§6)', async () => {
    h = agentsHarness();
    const { storage } = await newAgent('Rune');
    rmSync(storage.outputDir, { recursive: true });
    const gone = join(h.home, 'Gone', 'out');
    h.db.write(() =>
      h.db.conn.prepare('update agents set output_dir = ? where name = ?').run(gone, 'Rune'),
    );
    await h.restart().recover();
    expect(existsSync(gone)).toBe(false);
    h.db.write(() =>
      h.db.conn
        .prepare('update agents set output_dir = ? where name = ?')
        .run(storage.outputDir, 'Rune'),
    );
    await h.restart().recover();
    expect(existsSync(storage.outputDir)).toBe(true);
  });

  it('reorders the non-archived agents; a partial list is agent.invalid', async () => {
    h = agentsHarness();
    const a = await newAgent('A1');
    const b = await newAgent('B1');
    const c = await newAgent('C1');
    expect(await codeOf(() => h.service.reorder({ ids: [a.id, b.id] }, LOCAL))).toBe(
      'agent.invalid',
    );
    await h.service.reorder({ ids: [c.id, a.id, b.id] }, LOCAL);
    const page = await h.service.list({ state: 'active', limit: 2 }, 'local-desktop');
    expect(page.items.map((x) => x.name)).toEqual(['C1', 'A1']);
    expect(page.nextCursor).not.toBeNull();
    const next = await h.service.list(
      { state: 'active', limit: 2, cursor: page.nextCursor ?? undefined },
      'local-desktop',
    );
    expect(next).toMatchObject({ items: [{ name: 'B1' }], nextCursor: null });
  });
});

describe('agents.duplicate (L10 §5.3)', () => {
  it('copies identity with a fresh seed, brain, instructions as version 1 and settings; names "<name> copy"', async () => {
    h = agentsHarness();
    const source = await newAgent('Rune');
    const updated = await h.service.update(
      {
        id: source.id,
        rev: 1,
        patch: {
          instructions: 'A second version of the instructions.',
          limits: { maxSteps: 90 },
          temperature: 1.1,
        },
      },
      LOCAL,
    );
    h.clock.advance(1_000);
    const copy = (await h.service.duplicate({ id: source.id }, LOCAL)).value;
    expect(copy).toMatchObject({
      name: 'Rune copy',
      instructions: 'A second version of the instructions.',
      instructionsVersion: 1,
      temperature: 1.1,
      limits: { maxSteps: 90 },
      modelId: updated.value.modelId,
    });
    expect(copy.mascot.seed).not.toBe(source.mascot.seed);
    expect(copy.mascot.seed.startsWith(`${source.mascot.seed}-`)).toBe(true);
    expect(copy.storage.outputDir).not.toBe(source.storage.outputDir);
    expect((await h.service.duplicate({ id: source.id }, LOCAL)).value.name).toBe('Rune copy 2');
    expect(await codeOf(h.service.duplicate({ id: source.id, name: 'rune' }, LOCAL))).toBe(
      'agent.name_taken',
    );
  });
});

describe('creation drafts (L10 §4.2)', () => {
  it('keeps one open draft per client, resumable, discarded or expired after 7 idle days', async () => {
    h = agentsHarness();
    expect(await h.service.draft(LOCAL)).toBeNull();
    const first = await h.service.saveDraft({ step: 'identity', form: validForm() }, LOCAL);
    const second = await h.service.saveDraft(
      { step: 'brain', form: validForm({ name: 'Ada' }) },
      { ...LOCAL, clientId: 'window-after-reload' },
    );
    expect(second.value.id).toBe(first.value.id);
    expect(await h.service.draft(LOCAL)).toMatchObject({ step: 'brain', form: { name: 'Ada' } });
    expect(await h.service.draft(DEVICE)).toBeNull();
    await h.service.discardDraft({ id: first.value.id }, DEVICE);
    expect(await h.service.draft(LOCAL)).not.toBeNull();
    await h.service.discardDraft({ id: first.value.id }, LOCAL);
    expect(await h.service.draft(LOCAL)).toBeNull();
    await h.service.saveDraft({ step: 'identity', form: validForm() }, LOCAL);
    h.clock.advance(7 * 24 * 60 * 60 * 1000 + 1);
    expect(await h.service.draft(LOCAL)).toBeNull();
  });
});

it('resumes interrupted file cleanup before releasing the agent projections (§5.4)', async () => {
  h = agentsHarness();
  const { id, name } = await newAgent('Rune');
  const prior: string[] = [];
  const deleting = () => h.db.conn.prepare('select state from agents where id=?').pluck().get(id);
  const deps = {
    ...h.deps,
    artifacts: {
      async trashAgent(agentId: string) {
        expect(agentId).toBe(id);
        expect(deleting()).toBe('deleting');
        prior.push('trash');
      },
      releaseAgent(tx: WriteTx, agentId: string) {
        expect(agentId).toBe(id);
        expect(deleting()).toBe('deleting');
        tx.afterCommit(() => prior.push('released'));
      },
    },
    async cleanupFolders(agentId: string) {
      expect(agentId).toBe(id);
      prior.push('folders');
      if (prior.length === 2) throw new KodaError('storage.disk_full');
    },
  };
  await expect(
    createAgents(deps).service.delete({ id, confirmName: name }, LOCAL),
  ).rejects.toMatchObject({ code: 'storage.disk_full' });
  expect(deleting()).toBe('deleting');
  expect(prior).toEqual(['trash', 'folders']);
  await createAgents(deps).recover();
  expect(prior).toEqual(['trash', 'folders', 'trash', 'folders', 'released']);
  expect(deleting()).toBeUndefined();
  expect(eventNames().filter((name) => name === 'agent.deleted')).toHaveLength(1);
});
