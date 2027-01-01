import { KodaError } from '../kernel';
import { describe, expect, it, vi } from 'vitest';
import { migratedTestDb } from '../db/testing';
import { gitFixture, commit, putBlob, collect } from './testing';
import { snapshot } from './tree';

async function setup() {
  const kernel = migratedTestDb();
  try {
    const t = await gitFixture(kernel, process.env);
    await t.git.init('sha1', async () => {});
    return { ...t, close: kernel.close };
  } catch (error) {
    kernel.close();
    throw error;
  }
}

describe('L13 AC 19: read committed regular files, with no checkout', () => {
  it('preserves binary content, skips links, submodules and denied names, and computes a delta', async () => {
    const t = await setup();
    try {
      const { git } = t;
      const bytes = Buffer.from([0, 9, 10, 13, 255]);
      const stored = await putBlob(git, bytes);
      const first = await commit(git, [
        '100644 blob ' + stored + '\told.md',
        '100755 blob ' + stored + '\tcafé.md',
        '100644 blob ' + stored + '\tdenied.md',
        '120000 blob ' + stored + '\tlink',
        '160000 commit ' + 'f'.repeat(40) + '\tmodule',
      ]);
      const initial = await snapshot(git, first, undefined, { allowed: t.d.allowed });
      expect(initial.removed).toBeUndefined();
      expect(await collect(initial.files)).toEqual([
        { name: 'café.md', bytes },
        { name: 'old.md', bytes },
      ]);
      const next = await commit(
        git,
        ['100755 blob ' + stored + '\tcafé.md', '100644 blob ' + stored + '\tnew.md'],
        first,
      );
      const delta = await snapshot(git, next, first, { allowed: t.d.allowed });
      expect(delta.removed).toEqual(['old.md']);
      expect(await collect(delta.files)).toEqual([{ name: 'new.md', bytes }]);
      const same = await snapshot(git, next, next, { allowed: t.d.allowed });
      expect(same.removed).toEqual([]);
      expect(await collect(same.files)).toEqual([]);
      const stale = await snapshot(git, next, '0'.repeat(40), { allowed: t.d.allowed });
      expect(stale.removed).toBeUndefined();
      expect(await collect(stale.files)).toHaveLength(2);
    } finally {
      t.close();
    }
  });

  it('bounds the whole selected tree and handles skipped objects at the 1 MB boundary', async () => {
    const t = await setup();
    try {
      const { git } = t;
      const children = vi.spyOn(git, 'stream');
      const small = await putBlob(git, 'x');
      const exact = await putBlob(git, Buffer.alloc(1_000_000));
      const large = await putBlob(git, Buffer.alloc(1_000_001));
      const rows = Array.from(
        { length: 5000 },
        (_, i) => '100644 blob ' + small + '\tx' + String(i).padStart(4, '0'),
      );
      const revision = await commit(git, [
        '100644 blob ' + large + '\ta-large',
        '100644 blob ' + exact + '\tb-exact',
        ...rows,
      ]);
      const result = await snapshot(git, revision, undefined, {});
      expect(result.truncated).toBe(true);
      const files = await collect(result.files);
      expect(files).toHaveLength(5000);
      expect(files[0]?.name).toBe('b-exact');
      expect(files[0]?.bytes.length).toBe(1_000_000);
      expect(files.at(-1)?.name).toBe('x4998');
      files[1]!.bytes.fill(0);
      expect(files[2]!.bytes).toEqual(Buffer.from('x'));
      const next = await commit(git, rows, revision);
      const delta = await snapshot(git, next, revision, {});
      expect(delta.truncated).toBe(false);
      expect(delta.removed).toEqual(['b-exact']);
      expect(await collect(delta.files)).toEqual([{ name: 'x4999', bytes: Buffer.from('x') }]);
      const objects = children.mock.calls.filter(([args]) => args[0] === 'cat-file');
      expect(objects.filter(([args]) => args[1] === '--batch-check')).toHaveLength(5);
      expect(objects.filter(([args]) => args[1] === '--batch')).toHaveLength(2);
      const requests = (mode: string) =>
        objects
          .filter(([args]) => args[1] === mode)
          .map(
            ([, options]) => Buffer.from(options!.stdin!).toString().trimEnd().split('\n').length,
          );
      expect(requests('--batch-check')).toEqual([3, 1, 1, 3, 1]);
      expect(requests('--batch')).toEqual([2, 1]);
    } finally {
      t.close();
    }
  });

  it('counts the bytes of each alias against the batch budget and rechecks the next batch', async () => {
    const t = await setup();
    try {
      const { git } = t;
      const oid = await putBlob(git, Buffer.alloc(1_000_000, 1));
      const revision = await commit(
        git,
        Array.from({ length: 9 }, (_, i) => '100644 blob ' + oid + '\tfile' + i),
      );
      const result = await snapshot(git, revision, undefined, {});
      const run = git.run.bind(git);
      let count = 0;
      const read = vi.spyOn(git, 'run').mockImplementation(async (args, cap, options) => {
        const data = await run(args, cap, options);
        count += 1;
        if (count === 2) data[data.length - 2] = 0;
        return data;
      });
      const files = result.files[Symbol.asyncIterator]();
      for (let i = 0; i < 8; i += 1) {
        const file = await files.next();
        expect(file.done).toBe(false);
        expect(file.value).toMatchObject({ name: 'file' + i });
      }
      expect(read).toHaveBeenCalledTimes(1);
      await expect(files.next()).rejects.toMatchObject({ code: 'knowledge.repo_invalid' });
      expect(read).toHaveBeenCalledTimes(2);
    } finally {
      t.close();
    }
  });

  it('tolerates missing blobs only on a partial clone, never fetching them lazily', async () => {
    const t = await setup();
    try {
      const absent = 'a'.repeat(40);
      const rev = await commit(t.git, ['100644 blob ' + absent + '\tmissing']);
      await expect(snapshot(t.git, rev, undefined, {})).rejects.toMatchObject({
        code: 'knowledge.repo_invalid',
      });
      const result = await snapshot(t.git, rev, undefined, { filtered: true });
      expect(await collect(result.files)).toEqual([]);
    } finally {
      t.close();
    }
  });
});

it.each(['ls-tree', 'diff'])(
  'L13 AC 19: retains safe complete records after %s exceeds its response budget',
  async (command) => {
    const t = await setup();
    try {
      const { git } = t;
      const oid = await putBlob(git, 'ok');
      const previous = await commit(git, ['100644 blob ' + oid + '\told']);
      const revision = await commit(git, ['100644 blob ' + oid + '\tnew'], previous);
      const stream = git.stream.bind(git);
      vi.spyOn(git, 'stream').mockImplementation((args, options) => {
        if (args[0] !== command) return stream(args, options);
        return (async function* () {
          yield Buffer.from(
            command === 'ls-tree' ? '100644 blob ' + oid + '\tnew\0partial' : 'A\0ne',
          );
          throw new KodaError('knowledge.too_large');
        })();
      });
      const result = await snapshot(git, revision, previous, {});
      expect(result.truncated).toBe(true);
      expect(result.removed).toBeUndefined();
      expect(await collect(result.files)).toEqual([{ name: 'new', bytes: Buffer.from('ok') }]);
    } finally {
      t.close();
    }
  },
);
