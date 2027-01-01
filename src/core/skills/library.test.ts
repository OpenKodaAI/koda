import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SkillDetailSchema } from '@koda/contracts/entities/skills';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { fixture, form, local, device } from './testing';
import { createLibrary } from './library';

let t: ReturnType<typeof migratedTestDb>;
let f: ReturnType<typeof fixture>;
let lib: ReturnType<typeof createLibrary>;
let a: ReturnType<typeof seedToolRun>['agentId'], b: typeof a;
beforeEach(() => {
  t = migratedTestDb();
  a = seedToolRun(t).agentId;
  b = seedToolRun(t).agentId;
  f = fixture(t);
  lib = createLibrary(f.deps);
});
afterEach(() => f.close());

const save = async (name: string, id?: typeof a) =>
  (await lib.service.create({ form: form(name, id) }, local)).value;
const detail = async (id: string, version?: number) =>
  SkillDetailSchema.parse(await lib.service.get({ id, version }, local));

describe('skill library', () => {
  it('L12 AC 2: reserves library names across agents and permits separate owners of one local name', async () => {
    const own = await save('plan', a);
    await expect(save('plan')).rejects.toMatchObject({ code: 'skill.name_taken' });
    const second = await save('plan', b);
    expect(second.id).not.toBe(own.id);
    await expect(save('plan', a)).rejects.toMatchObject({ code: 'skill.name_taken' });
    await save('global');
    await expect(save('global', b)).rejects.toMatchObject({ code: 'skill.name_taken' });
    expect(lib.index(a).map((s) => s.name)).toEqual(['plan', 'global']);
  });

  it('L12 AC 7: accepts one optimistic update and appends a restore without changing the earlier version', async () => {
    const { id } = await save('old');
    const changed = { ...form('old'), instructions: 'New instructions.' };
    const update = () => lib.service.update({ id, baseVersion: 1, form: changed }, local);
    const first = await update();
    expect(first.value.version).toBe(2);
    await expect(update()).rejects.toMatchObject({ code: 'db.conflict' });
    expect((await lib.service.restoreVersion({ id, version: 1 }, local)).value).toMatchObject({
      instructions: 'Plan it.',
      version: 3,
    });
    expect((await detail(id, 2)).instructions).toBe(changed.instructions);
    expect((await detail(id)).versions.map((v) => v.version)).toEqual([3, 2, 1]);
  });

  it('L12 AC 12: disabling a library skill is agent-local and does not alter an earlier index', async () => {
    const { id } = await save('plan');
    const frozen = lib.index(a);
    await lib.service.setEnabled({ skillId: id, agentId: a, enabled: false }, local);
    expect(lib.index(a)).toEqual([]);
    expect(frozen[0]?.id).toBe(id);
    expect(lib.index(b)[0]?.id).toBe(id);
    expect(() => lib.load(a, 'plan')).toThrowError(
      expect.objectContaining({ code: 'skill.not_available' }),
    );
    await lib.service.move({ id, placement: { scope: 'agent', agentId: b } }, local);
    expect(lib.agents.disabledSkills(a)).toEqual([]);
  });

  it('L12 AC 13: copying to an agent disables the library original atomically', async () => {
    const { id } = await save('plan');
    const input = {
      id,
      placement: { scope: 'agent' as const, agentId: a },
      title: 'My plan',
      suffix: 'ada',
    };
    t.db.setBeforeCommit(() => {
      throw new Error('abort');
    });
    await expect(Promise.resolve().then(() => lib.service.copy(input, local))).rejects.toThrow();
    t.db.setBeforeCommit(undefined);
    expect(lib.index(a).map((s) => s.name)).toEqual(['plan']);
    expect((await lib.service.copy(input, local)).value.name).toBe('plan-ada');
    expect(lib.agents.disabledSkills(a)).toEqual(['plan']);
    expect(lib.index(a).map((s) => s.name)).toEqual(['plan-ada']);
    expect(lib.index(b).map((s) => s.name)).toEqual(['plan']);
  });

  it('retains a tombstone for one day and rejects stale or conflicting undo', async () => {
    const { id } = await save('plan');
    await lib.service.delete({ id }, local);
    expect(lib.index(a)).toEqual([]);
    await lib.service.restore({ id }, local);
    expect(lib.index(a)[0]?.id).toBe(id);
    await lib.service.delete({ id }, local);
    const taken = await save('plan', a);
    await expect(
      Promise.resolve().then(() => lib.service.restore({ id }, local)),
    ).rejects.toMatchObject({ code: 'skill.name_taken' });
    await lib.service.delete({ id: taken.id }, local);
    t.clock.advance(86_400_001);
    lib.purge();
    expect(t.db.conn.prepare('select count(*) from skills').pluck().get()).toBe(0);
  });

  it('L12 AC 23: pruning version 2 releases its file only and preserves version 1 after 101 saves', async () => {
    const first = await f.upload('v1.txt', 'first');
    const second = await f.upload('v2.txt', 'second');
    const { id } = (
      await lib.service.create(
        {
          form: { ...form('plan'), files: [{ name: first.name, sizeBytes: first.sizeBytes }] },
          files: [first],
        },
        local,
      )
    ).value;
    await lib.service.update(
      {
        id,
        baseVersion: 1,
        form: { ...form('plan'), files: [{ name: second.name, sizeBytes: second.sizeBytes }] },
        files: [second],
      },
      local,
    );
    for (let baseVersion = 2; baseVersion <= 100; baseVersion++)
      await lib.service.update({ id, baseVersion, form: form('plan') }, local);
    const info = await detail(id);
    expect(info.versions).toHaveLength(100);
    expect(info.versions.map((v) => v.version)).not.toContain(2);
    expect(f.deps.blobs.info(second.blobId)?.refs).toBe(0);
    expect(f.deps.blobs.info(first.blobId)?.refs).toBe(1);
    expect(await lib.service.file({ id, path: 'v1.txt', version: 1 }, local)).toEqual({
      text: 'first',
    });
  });

  it('L12 AC 5: load reports the manifest, and file reads require exact membership', async () => {
    const ref = await f.upload('guide.md', 'Contents.');
    const { id } = (
      await lib.service.create(
        {
          form: { ...form('help'), files: [{ name: ref.name, sizeBytes: ref.sizeBytes }] },
          files: [ref],
        },
        local,
      )
    ).value;
    expect(lib.load(a, 'help')).toMatchObject({
      id,
      instructions: 'Plan it.',
      files: [{ name: ref.name, sizeBytes: 9, script: false }],
    });
    expect(await lib.readText(a, 'help', 'guide.md')).toBe('Contents.');
    await expect(lib.readText(a, 'help', '../outside')).rejects.toMatchObject({
      code: 'skill.file_not_found',
    });
    const copy = await lib.service.duplicate({ id }, device);
    expect(copy.value.scriptsTrusted).toBe(false);
  });
});
