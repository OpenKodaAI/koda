import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { WriteTx } from '../db';
import { createAgents } from './agents';
import { KodaError } from '../kernel';
import type { Agent } from '@koda/contracts/entities/agent';
import { DEVICE, LOCAL, agentsHarness, validForm, type AgentsHarness } from './testing';

let h: AgentsHarness;
afterEach(() => h.close());

async function failure(call: Promise<unknown> | (() => unknown)): Promise<KodaError> {
  try {
    await (typeof call === 'function' ? call() : call);
  } catch (error) {
    if (error instanceof KodaError) return error;
    throw error;
  }
  throw new Error('expected a failure');
}

async function newAgent(name = 'Rune') {
  return (await h.service.create({ form: validForm({ name }) }, LOCAL)).value;
}

const text = (n: number) => `Version ${n} of the instructions, long enough.`;

describe('agents.update (L10 §3.2)', () => {
  it('L10 AC 4: a stale rev returns db.conflict and leaves the row unchanged', async () => {
    h = agentsHarness();
    const agent = await newAgent();
    const updated = await h.service.update(
      { id: agent.id, rev: 1, patch: { role: 'Reviewer' } },
      LOCAL,
    );
    expect(updated.value.rev).toBe(2);
    const before = h.db.conn.prepare('select * from agents').get();
    const error = await failure(
      h.service.update({ id: agent.id, rev: 1, patch: { role: 'Tester' } }, LOCAL),
    );
    expect(error.code).toBe('db.conflict');
    expect(h.db.conn.prepare('select * from agents').get()).toEqual(before);
  });

  it('L10 AC 5: changing instructions creates version n+1; past 51 versions the oldest but version 1 is pruned', async () => {
    h = agentsHarness();
    const agent = await newAgent();
    let rev = agent.rev;
    for (let n = 2; n <= 51; n += 1) {
      const { value } = await h.service.update(
        { id: agent.id, rev, patch: { instructions: text(n) } },
        LOCAL,
      );
      expect(value.instructionsVersion).toBe(n);
      rev = value.rev;
    }
    // Same text again: no new version.
    const same = await h.service.update(
      { id: agent.id, rev, patch: { instructions: text(51) } },
      LOCAL,
    );
    expect(same.value.instructionsVersion).toBe(51);
    expect(await h.service.instructionVersions({ id: agent.id })).toHaveLength(51);
    await h.service.update(
      { id: agent.id, rev: same.value.rev, patch: { instructions: text(52) } },
      LOCAL,
    );
    const versions = (await h.service.instructionVersions({ id: agent.id })).map((v) => v.version);
    expect(versions).toHaveLength(51);
    expect(versions[0]).toBe(52);
    expect(versions).toContain(1);
    expect(versions).not.toContain(2);
  });

  it('restores an old version as the newest one; an unknown version is agent.version_not_found', async () => {
    h = agentsHarness();
    const agent = await newAgent();
    await h.service.update({ id: agent.id, rev: 1, patch: { instructions: text(2) } }, LOCAL);
    const restored = await h.service.restoreInstructions({ id: agent.id, version: 1 }, LOCAL);
    expect(restored.value.instructionsVersion).toBe(3);
    expect(restored.value.instructions).toBe(agent.instructions);
    const error = await failure(() =>
      h.service.restoreInstructions({ id: agent.id, version: 9 }, LOCAL),
    );
    expect(error.code).toBe('agent.version_not_found');
  });

  it('renames with the uniqueness rule and applies brain, limits and permissions in one write', async () => {
    h = agentsHarness();
    await newAgent('Ada');
    const agent = await newAgent();
    expect(
      (await failure(h.service.update({ id: agent.id, rev: 1, patch: { name: 'ADA' } }, LOCAL)))
        .code,
    ).toBe('agent.name_taken');
    const { value } = await h.service.update(
      {
        id: agent.id,
        rev: 1,
        patch: {
          name: 'Runa',
          temperature: 0.4,
          maxOutputTokens: 4_000,
          autoCompact: 'off',
          fallbackModelId: 'model-b',
          limits: { taskLimit: 4 },
          permissions: { mode: 'auto-edit', canPublish: true },
        },
      },
      LOCAL,
    );
    expect(value).toMatchObject({
      name: 'Runa',
      temperature: 0.4,
      maxOutputTokens: 4_000,
      autoCompact: 'off',
      fallbackModelId: 'model-b',
      limits: { taskLimit: 4, maxSteps: 60 },
      permissions: { mode: 'auto-edit', canPublish: true },
    });
    const fallbackSame = await failure(
      h.service.update(
        { id: agent.id, rev: value.rev, patch: { fallbackModelId: 'model-a' } },
        LOCAL,
      ),
    );
    expect(fallbackSame.messageRef.params).toEqual({ fallbackModelId: 'fallbackSame' });
  });

  it('L10 AC 23 (update part): a widening patch from a device is rpc.forbidden and writes nothing; a narrowing one succeeds', async () => {
    h = agentsHarness();
    const agent = await newAgent();
    const widen = [
      { permissions: { mode: 'full-access' as const } },
      { permissions: { canSendMessages: true } },
      { permissions: { audience: 'workspace' as const } },
      { tools: [{ integrationId: 'github', access: 'read' as const, requiresApproval: true }] },
    ];
    for (const patch of widen) {
      const error = await failure(h.service.update({ id: agent.id, rev: 1, patch }, DEVICE));
      expect(error.code, JSON.stringify(patch)).toBe('rpc.forbidden');
    }
    expect((await h.service.get({ id: agent.id })).rev).toBe(1);
    const { value } = await h.service.update(
      { id: agent.id, rev: 1, patch: { permissions: { mode: 'plan' } } },
      DEVICE,
    );
    expect(value.permissions.mode).toBe('plan');
  });
});

describe('output and extra folders (L10 §5.5)', () => {
  async function dirError(path: string, id: Agent['id'], rev: number): Promise<string> {
    const error = await failure(
      h.service.update({ id, rev, patch: { storage: { outputDir: path } } }, LOCAL),
    );
    return error.code === 'storage.invalid_dir'
      ? `${error.code}:${String(error.messageRef.params?.['reason'])}`
      : error.code;
  }

  it('L10 AC 17: refuses the data dir, ~/.ssh, another agent folder and ~/Koda/agents; asks trust outside ~/Koda', async () => {
    h = agentsHarness();
    const other = await newAgent('Ada');
    const agent = await newAgent();
    const id = agent.id;
    mkdirSync(join(h.home, '.ssh'), { recursive: true });
    expect(await dirError(join(h.dataDir, 'out'), id, 1)).toBe('storage.invalid_dir:dirForbidden');
    expect(await dirError('~/.ssh/agent', id, 1)).toBe('storage.invalid_dir:dirForbidden');
    expect(await dirError(join(other.storage.outputDir, 'sub'), id, 1)).toBe(
      'storage.invalid_dir:dirForbidden',
    );
    expect(await dirError('~/Koda/agents', id, 1)).toBe('storage.invalid_dir:dirForbidden');
    expect(await dirError('relative/path', id, 1)).toBe('storage.invalid_dir:dirInvalid');
    expect(await dirError('~', id, 1)).toBe('storage.invalid_dir:dirForbidden');

    const outside = join(h.home, 'Projects', 'out');
    expect(await dirError(outside, id, 1)).toBe('folder.untrusted');
    const asked = await failure(
      h.service.update({ id, rev: 1, patch: { storage: { outputDir: outside } } }, LOCAL),
    );
    // The question about the folder names it as it is on disk, with its config files (R5557).
    expect(asked.messageRef.params).toEqual({
      field: 'outputDir',
      path: join(realpathSync.native(h.home), 'Projects', 'out'),
      files: 'AGENTS.md, .mcp.json',
    });
    h.trusted.add(join(realpathSync.native(h.home), 'Projects', 'out'));
    const { value } = await h.service.update(
      { id, rev: 1, patch: { storage: { outputDir: outside } } },
      LOCAL,
    );
    expect(value.storage.outputDir).toBe(join(realpathSync.native(h.home), 'Projects', 'out'));
  });

  it('L10 AC 17: refuses the workspace folder, its agents folder and their ancestors, even for a sole agent', async () => {
    h = agentsHarness();
    const { id } = await newAgent();
    for (const path of ['~/Koda', '~/Koda/agents', join(h.home, 'Koda')]) {
      expect(await dirError(path, id, 1), path).toBe('storage.invalid_dir:dirForbidden');
    }
    const extra = await failure(
      h.service.update(
        { id, rev: 1, patch: { storage: { extraDirs: [{ path: '~/Koda', access: 'read' }] } } },
        LOCAL,
      ),
    );
    expect(extra.messageRef.params?.['reason']).toBe('dirForbidden');
    // A folder of its own inside the workspace stays allowed.
    const own = await h.service.update(
      { id, rev: 1, patch: { storage: { outputDir: '~/Koda/rune-notes' } } },
      LOCAL,
    );
    expect(own.value.storage.outputDir).toBe(
      join(realpathSync.native(h.home), 'Koda', 'rune-notes'),
    );
  });

  it('L10 §5.5: a default folder is never inside or an ancestor of another agent folder', async () => {
    h = agentsHarness();
    const ada = await newAgent('Ada');
    await h.service.update(
      { id: ada.id, rev: 1, patch: { storage: { outputDir: '~/Koda/agents/rune/inner' } } },
      LOCAL,
    );
    const rune = await newAgent('Rune');
    expect(rune.storage.outputDir).toBe(join(h.home, 'Koda', 'agents', 'rune-2'));
  });

  it('L10 §5.5: refuses an ancestor of a denied folder and, on a case-insensitive file system, any case', async () => {
    h = agentsHarness({ platform: 'darwin' });
    const { id } = await newAgent();
    mkdirSync(join(h.home, '.ssh'), { recursive: true });
    for (const path of ['~/.config', '~/Library', join(h.dataDir, '..'), '~/.SSH/agent']) {
      expect(await dirError(path, id, 1), path).toBe('storage.invalid_dir:dirForbidden');
    }
  });

  it('L10 AC 17: "Data Bot" then "Data-Bot" gives the second data-bot-2 even when the first folder is empty', async () => {
    h = agentsHarness();
    const first = await newAgent('Data Bot');
    const second = await newAgent('Data-Bot');
    expect(first.storage.outputDir).toBe(join(h.home, 'Koda', 'agents', 'data-bot'));
    expect(second.storage.outputDir).toBe(join(h.home, 'Koda', 'agents', 'data-bot-2'));
  });

  it('skips a default folder that exists and is not empty', async () => {
    h = agentsHarness();
    const dir = join(h.home, 'Koda', 'agents', 'rune');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'notes.txt'), 'mine');
    expect((await newAgent()).storage.outputDir).toBe(`${dir}-2`);
  });

  it('stores extra folders inside the workspace and refuses one that another agent owns', async () => {
    h = agentsHarness();
    const other = await newAgent('Ada');
    const agent = await newAgent();
    const shared = join(h.home, 'Koda', 'shared');
    const { value } = await h.service.update(
      {
        id: agent.id,
        rev: 1,
        patch: { storage: { extraDirs: [{ path: shared, access: 'read' }] } },
      },
      LOCAL,
    );
    expect(value.storage.extraDirs).toEqual([
      { path: join(realpathSync.native(h.home), 'Koda', 'shared'), access: 'read' },
    ]);
    const error = await failure(
      h.service.update(
        {
          id: other.id,
          rev: 1,
          patch: { storage: { extraDirs: [{ path: shared, access: 'write' }] } },
        },
        LOCAL,
      ),
    );
    expect(error.code).toBe('storage.invalid_dir');
  });
});

it('returns measured usage, updates status after a limit edit and invalidates a moved output folder', async () => {
  h = agentsHarness();
  const { id } = await newAgent();
  const seen: string[] = [];
  let measured = true;
  const deps = {
    ...h.deps,
    accounting: {
      summary: () =>
        measured ? { usedBytes: 2048, status: 'ok' as const } : { usedBytes: null, status: null },
      invalidate(tx: WriteTx, agent: string) {
        tx.afterCommit(() => {
          measured = false;
          seen.push('invalidated ' + agent);
        });
      },
      onLimitChanged(tx: WriteTx, agent: string) {
        tx.afterCommit(() => seen.push('changed ' + agent));
      },
    },
  };
  const { service } = createAgents(deps);
  const result = await service.update(
    { id, rev: 1, patch: { storage: { limitBytes: 4 * 1024 ** 3 } } },
    LOCAL,
  );
  expect(result.value.storage).toMatchObject({ usedBytes: 2048, status: 'ok' });
  const outputDir = join(h.home, 'Koda', 'other');
  await service.update({ id, rev: 2, patch: { storage: { outputDir } } }, LOCAL);
  expect((await service.get({ id })).storage.usedBytes).toBeNull();
  expect(seen).toEqual(['changed ' + id, 'invalidated ' + id]);
});
