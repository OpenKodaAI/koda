import type * as NativeFs from 'node:fs';
import {
  closeSync,
  lstatSync,
  readdirSync,
  openSync,
  writeSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { KodaError } from '../kernel';
import { checkoutFixture } from '../../../test/fixtures/m6-skill-checkout';
import { createMaterializer } from './materialize';
import { local } from './testing';

const delayed = vi.hoisted(() => ({ times: undefined as NativeFs.BigIntStats | undefined }));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof NativeFs>();
  return {
    ...fs,
    renameSync: vi.fn(fs.renameSync),
    lstatSync(path: NativeFs.PathLike, options?: NativeFs.StatOptions) {
      const stat = fs.lstatSync(path, options);
      const held = delayed.times;
      if (stat && held && stat.dev === held.dev && stat.ino === held.ino && 'mtimeNs' in stat) {
        stat.mtimeNs = held.mtimeNs;
        stat.ctimeNs = held.ctimeNs;
      }
      return stat;
    },
  };
});

function setup() {
  const t = migratedTestDb();
  return checkoutFixture(t, seedToolRun(t));
}

it('L12 AC 16: a byte-identical user replacement is not an owned folder on release or boot', async () => {
  const { dir, spec, lease, cli } = await setup();
  const before = readFileSync(spec);
  renameSync(dir, dir + '.original');
  mkdirSync(dir);
  writeFileSync(spec, before);
  await lease.release();
  await cli.recover();
  expect(existsSync(spec)).toBe(true);
  expect(readFileSync(spec)).toEqual(before);
});
it('L12 AC 16: a removed receipt cannot be used for recovery', async () => {
  const { t, dir, lib } = await setup();
  t.db.conn.prepare('update skill_materializations set proof=null').run();
  await createMaterializer(lib).recover();
  expect(existsSync(dir)).toBe(true);
});
it('L12 AC 11: a tampered external receipt fails before adoption', async () => {
  const { t, spec, lease, cli, skill, family } = await setup();
  writeFileSync(spec, readFileSync(spec, 'utf8') + 'Changed.');
  await lease.beforeTurn();
  expect(t.db.conn.prepare('update skill_external_edits set proof=?').run('copied').changes).toBe(
    1,
  );
  await expect(
    cli.resolveExternalEdit({ root: family, skillId: skill.id, accept: true }, local),
  ).rejects.toMatchObject({ code: 'guardrail.denied' });
  await lease.release();
});
it('L12 §6: a failed seal leaves no published copy and no checkout record', async () => {
  const { t, f, dir, lease, cli, skill } = await setup();
  await lease.release();
  if (!f.deps.cli?.ownership || !skill.agentId) throw new Error('Missing owner');
  f.deps.cli.ownership.issue = () => {
    throw new KodaError('vault.locked');
  };
  const session = Array.from(f.sessions.keys())[0]!;
  const next = await cli.materialize(skill.agentId, session);
  expect(existsSync(dir)).toBe(false);
  expect(t.db.conn.prepare('select * from skill_materializations').all()).toEqual([]);
  expect(f.warnings).toContain(session);
  await next.release();
});

it('L12 AC 17: same-size bytes changed after inspection survive the retirement step', async () => {
  const { f, lease, spec, t } = await setup();
  const original = readFileSync(spec, 'utf8');
  const replacement = original.slice(0, -1) + '!';
  const issuer = f.deps.cli?.ownership;
  if (!issuer) throw new Error('Missing test authority');
  const accept = issuer.accepts;
  let checks = 0;
  issuer.accepts = (...args) => {
    if (++checks === 3) writeFileSync(spec, replacement);
    return accept(...args);
  };
  await lease.release();
  expect(checks).toBeGreaterThanOrEqual(3);
  const preserved = t.db.conn.prepare('select dir from skill_external_edits').pluck().get();
  expect(preserved).toBeTypeOf('string');
  expect(readFileSync(join(String(preserved), 'SKILL.md'), 'utf8')).toBe(replacement);
});

function hiddenWriter(root: string) {
  const edits = join(root, '.koda', 'skill-edits', '.agents');
  const name = readdirSync(edits).find((name) => name.startsWith('koda-plan.external-'));
  if (!name) throw new Error('Missing retired checkout');
  return openSync(join(edits, name, 'SKILL.md'), 'r+');
}

function refuseMove() {
  vi.mocked(renameSync).mockImplementationOnce(() => {
    throw Object.assign(new Error('Open descendant'), { code: 'EPERM' });
  });
}

async function lateWrite(checkpoint: number, mode: 'native' | 'delayed' | 'blocked' | 'held') {
  const { f, lease, spec, t, root, cli } = await setup();
  const original = readFileSync(spec, 'utf8');
  const replacement = Buffer.from(original.slice(0, -1) + '!');
  const issuer = f.deps.cli?.ownership;
  if (!issuer) throw new Error('Missing test authority');
  const accept = issuer.accepts;
  if (mode === 'delayed') delayed.times = lstatSync(spec, { bigint: true });
  if (mode === 'blocked') refuseMove();
  let writer = mode === 'delayed' || mode === 'held' ? undefined : openSync(spec, 'r+');
  let hiddenChecks = 0;
  function closeWriter() {
    if (writer !== undefined) closeSync(writer);
    writer = undefined;
  }
  try {
    issuer.accepts = (...args) => {
      if (!existsSync(spec)) {
        ++hiddenChecks;
        // If the OS disallows carrying the writer through a rename, open before the final read.
        if (hiddenChecks === 1) writer ??= hiddenWriter(root);
        if (hiddenChecks === checkpoint && writer !== undefined) {
          writeSync(writer, replacement, 0, replacement.length, 0);
          if (mode === 'held') refuseMove();
          else if (process.platform === 'win32') closeWriter();
        }
      }
      return accept(...args);
    };
    await lease.release();
    if (mode === 'blocked') expect(hiddenChecks).toBe(0);
    if (!hiddenChecks && writer !== undefined) {
      expect(mode === 'blocked' || process.platform === 'win32').toBe(true);
      expect(vi.mocked(renameSync).mock.results.at(-1)).toMatchObject({
        type: 'throw',
        value: { code: expect.stringMatching(/^(EPERM|EBUSY|EACCES)$/) },
      });
      expect(readFileSync(spec, 'utf8')).toBe(original);
      expect(f.warnings).toHaveLength(1);
      closeWriter();
      await cli.recover();
    }
  } finally {
    delayed.times = undefined;
    vi.mocked(renameSync).mockReset();
    closeWriter();
  }
  expect(hiddenChecks).toBeGreaterThanOrEqual(checkpoint);
  const preserved = t.db.conn.prepare('select dir from skill_external_edits').pluck().get();
  expect(preserved).toBeTypeOf('string');
  expect(readFileSync(join(String(preserved), 'SKILL.md'))).toEqual(replacement);
}

it.each([2, 3])(
  'L12 AC 17: an existing writer can change the hidden checkout during retirement at check %i',
  (checkpoint) => lateWrite(checkpoint, 'native'),
);

it.each([2, 3])(
  'L12 AC 17: delayed file times cannot hide a same-size write at retirement check %i',
  (checkpoint) => lateWrite(checkpoint, 'delayed'),
);

it.each([2, 3])(
  'L12 AC 17: recovery after a refused move preserves a late write at hidden check %i',
  (checkpoint) => lateWrite(checkpoint, 'blocked'),
);

it.each([2, 3])(
  'L12 AC 17: a writer holding the retired folder cannot prevent review at check %i',
  (checkpoint) => lateWrite(checkpoint, 'held'),
);

it.each([true, false])(
  'L12 AC 16, 17: a refused rename retains ownership through recovery after a writer closes (edit %s)',
  async (edit) => {
    const { f, lease, spec, t, dir, cli } = await setup();
    const original = readFileSync(spec);
    const receipt = t.db.conn.prepare('select proof from skill_materializations').pluck();
    const prior = receipt.get();
    expect(prior).toBeTypeOf('string');
    const writer = openSync(spec, 'r+');
    refuseMove();
    try {
      await lease.release();
      expect(renameSync).toHaveBeenLastCalledWith(
        dir,
        expect.stringContaining('koda-plan.external-'),
      );
      expect(f.warnings).toHaveLength(1);
      expect(receipt.get()).toBe(prior);
      expect(readFileSync(spec)).toEqual(original);
      if (edit) writeSync(writer, Buffer.from('Edit'), 0, 4, original.length);
    } finally {
      closeSync(writer);
    }
    await cli.recover();
    await cli.recover();
    expect(receipt.get()).toBeUndefined();
    expect(existsSync(spec)).toBe(false);
    const edits = t.db.conn.prepare('select dir from skill_external_edits').pluck().all();
    expect(edits).toHaveLength(edit ? 1 : 0);
    if (edit)
      expect(readFileSync(join(String(edits[0]), 'SKILL.md'), 'utf8')).toBe(
        original.toString() + 'Edit',
      );
  },
);
