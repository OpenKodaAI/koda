import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { KodaError } from '../kernel';
import { directoryKey } from './cli-ownership';
import { checkoutFixture } from '../../../test/fixtures/m6-skill-checkout';
import { createMaterializer } from './materialize';
import { form, local } from './testing';

async function retirement() {
  const t = migratedTestDb();
  const c = await checkoutFixture(t, seedToolRun(t));
  const original = readFileSync(c.spec, 'utf8');
  const replacement = original + 'Edit.';
  const receipt = t.db.conn.prepare('select * from skill_materializations');
  const pending = t.db.conn.prepare('select dir from skill_external_edits').pluck();
  function afterDrop(write: () => void) {
    t.db.setBeforeCommit((tx) => {
      if (receipt.get() || pending.get()) return;
      t.db.setBeforeCommit(undefined);
      tx.afterCommit(() => {
        const [dir] = readdirSync(c.edits);
        if (!dir) throw new Error('Missing retired checkout');
        writeFileSync(join(c.edits, dir, 'SKILL.md'), replacement);
        write();
      });
    });
  }
  return { ...c, t, original, replacement, receipt, pending, afterDrop };
}

it.each(['drop', 'early edit', 'late edit'])(
  'L12 AC 16, 17: a failed commit retains the original checkout through restart (%s)',
  async (stage) => {
    const { t, f, lib, lease, spec, original, replacement, receipt, pending, afterDrop } =
      await retirement();
    const prior = receipt.get();
    expect(prior).toBeDefined();
    t.clock.advance(10);
    const fail = () => {
      if (stage === 'drop' || pending.get()) throw new KodaError('db.conflict');
    };
    if (stage === 'early edit') writeFileSync(spec, replacement);
    if (stage === 'late edit') afterDrop(() => t.db.setBeforeCommit(fail));
    else t.db.setBeforeCommit(fail);
    try {
      await lease.release();
    } finally {
      t.db.setBeforeCommit(undefined);
    }
    expect(f.warnings).toHaveLength(1);
    expect(f.taints).toEqual([]);
    expect(pending.all()).toEqual([]);
    expect(readFileSync(spec, 'utf8')).toBe(stage === 'drop' ? original : replacement);
    expect(receipt.get()).toEqual(prior);
    const reboot = createMaterializer(lib);
    await reboot.recover();
    await reboot.recover();
    expect(receipt.get()).toBeUndefined();
    expect(existsSync(spec)).toBe(false);
    expect(pending.all()).toHaveLength(stage === 'drop' ? 0 : 1);
    if (stage !== 'drop')
      expect(readFileSync(join(String(pending.get()), 'SKILL.md'), 'utf8')).toBe(replacement);
  },
);

it.each(['accept', 'second edit', 'other directory', 'new version'])(
  'L12 AC 11, 17: a post-commit edit keeps its own identity despite an occupied checkout (%s)',
  async (action) => {
    const {
      t,
      f,
      cli,
      lib,
      lease,
      family,
      skill,
      dir,
      spec,
      edits,
      replacement,
      pending,
      afterDrop,
      sessionId,
      agentId,
    } = await retirement();
    const key = directoryKey(dir);
    afterDrop(() => {
      mkdirSync(dir);
      writeFileSync(spec, 'Concurrent folder');
    });
    await lease.release();
    expect(readFileSync(spec, 'utf8')).toBe('Concurrent folder');
    expect(pending.all()).toHaveLength(1);
    expect(f.taints).toEqual([sessionId]);
    expect(f.warnings).toEqual([]);
    const path = String(pending.get());
    expect(dirname(path)).toBe(edits);
    expect(basename(path)).toMatch(/^koda-plan\.external-\d+(-[0-9A-Z]+)?$/);
    expect(directoryKey(path)).toBe(key);
    const file = join(path, 'SKILL.md');
    expect(readFileSync(file, 'utf8')).toBe(replacement);
    if (action === 'second edit') writeFileSync(file, replacement + 'Again.');
    if (action === 'other directory') {
      renameSync(path, path + '.first');
      mkdirSync(path);
      writeFileSync(file, replacement);
    }
    if (action === 'new version') {
      await lib.service.update(
        {
          id: skill.id,
          baseVersion: 1,
          form: { ...form('plan', agentId), instructions: 'Revised.' },
        },
        local,
      );
      await cli.settle();
    }
    const result = cli.resolveExternalEdit(
      { root: family, skillId: skill.id, accept: true },
      local,
    );
    if (action === 'accept') {
      await expect(result).resolves.toMatchObject({
        value: { version: 2, scriptsTrusted: false, instructions: 'Plan it.Edit.' },
      });
      expect(
        t.db.conn
          .prepare('select author,tainted from skill_versions where skill_id=? and version=2')
          .get(skill.id),
      ).toMatchObject({ author: 'external', tainted: 1 });
      expect(pending.all()).toEqual([]);
    } else {
      await expect(result).rejects.toMatchObject({
        code: action === 'other directory' ? 'guardrail.denied' : 'db.conflict',
      });
      expect(pending.all()).toEqual([path]);
    }
    expect(readFileSync(spec, 'utf8')).toBe('Concurrent folder');
  },
);

it.each(['checkout', 'edit root', 'destination'])(
  'L12 AC 16: refuses a concurrent %s replacement during retirement authorization',
  async (change) => {
    const { f, t, lease, dir, edits, original, spec, pending, receipt } = await retirement();
    const owner = f.deps.cli?.ownership;
    if (!owner) throw new Error('Missing owner');
    const accept = owner.accepts;
    const target = join(edits, 'koda-plan.external-' + t.clock.now());
    const prior = receipt.get();
    let auth = 0;
    owner.accepts = (...args) => {
      if (++auth === 3) {
        if (change === 'destination') mkdirSync(target);
        else {
          const path = change === 'checkout' ? dir : edits;
          renameSync(path, path + '.kept');
          mkdirSync(path);
          if (change === 'checkout') writeFileSync(spec, 'Concurrent folder');
        }
      }
      return accept(...args);
    };
    await lease.release();
    expect(auth).toBeGreaterThanOrEqual(3);
    expect(readFileSync(spec, 'utf8')).toBe(change === 'checkout' ? 'Concurrent folder' : original);
    if (change === 'checkout')
      expect(readFileSync(join(dir + '.kept', 'SKILL.md'), 'utf8')).toBe(original);
    if (change === 'destination') expect(readdirSync(target)).toEqual([]);
    else expect(readdirSync(edits)).toEqual([]);
    expect(receipt.get()).toEqual(prior);
    expect(pending.all()).toEqual([]);
    expect(f.warnings).toHaveLength(1);
  },
);
