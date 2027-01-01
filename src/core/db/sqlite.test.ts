import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { openDb } from './sqlite';
import { migratedTestDb } from './testing';

let t: ReturnType<typeof migratedTestDb>;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());

describe('writer connection', () => {
  it('L02 §5.5 loads only the pinned vector extension and keeps SQL extension loading disabled', () => {
    expect(t.db.vector).toBe(true);
    expect(t.db.conn.prepare('SELECT vec_version()').pluck().get()).toBe('v0.1.9');
    expect(() => t.db.conn.prepare("SELECT load_extension('untrusted')").get()).toThrow();
  });

  it('L02 AC 18: an absent vector binary leaves a working FTS writer', () => {
    const load = vi.spyOn(Database.prototype, 'loadExtension').mockImplementation(() => {
      throw new Error('missing optional extension');
    });
    const db = openDb(':memory:', t);
    try {
      expect(load).toHaveBeenCalledOnce();
      expect(db.vector).toBe(false);
      db.conn.exec(
        "CREATE VIRTUAL TABLE words USING fts5(word);INSERT INTO words VALUES('biblioteca')",
      );
      expect(
        db.conn.prepare("SELECT word FROM words WHERE words MATCH 'biblioteca'").pluck().get(),
      ).toBe('biblioteca');
    } finally {
      db.close();
      load.mockRestore();
    }
  });

  it('applies the L02 §5.2 pragmas', () => {
    const p = (name: string) => t.db.conn.pragma(name, { simple: true });
    expect(p('journal_mode')).toBe('wal');
    expect(p('synchronous')).toBe(1);
    expect(p('foreign_keys')).toBe(1);
    expect(p('busy_timeout')).toBe(2_000);
    expect(p('temp_store')).toBe(2);
    expect(p('cache_size')).toBe(-65536);
    expect(p('trusted_schema')).toBe(0);
  });

  it.skipIf(process.platform === 'win32')('creates the database file with mode 0600', () => {
    expect(statSync(t.file).mode & 0o777).toBe(0o600);
  });

  it('commits, rolls back on throw, refuses async callbacks and nesting', async () => {
    t.db.write(({ conn }) => conn.prepare("insert into kernel_meta values ('a', '1', 0)").run());
    expect(() =>
      t.db.write(({ conn }) => {
        conn.prepare("insert into kernel_meta values ('b', '1', 0)").run();
        throw new Error('no');
      }),
    ).toThrow('no');
    expect(() => t.db.write(async () => 1)).toThrow(
      expect.objectContaining({ code: 'core.internal' }),
    );
    expect(() => t.db.write(() => t.db.write(() => 1))).toThrow(/nested/);
    expect(t.db.conn.prepare('select key from kernel_meta').pluck().all()).toEqual(['a']);
  });

  it('runs the before-commit hook inside the transaction, so a throw there rolls it back', () => {
    const count = () => t.db.conn.prepare('select count(*) from settings').pluck().get();
    const seen: boolean[] = [];
    t.db.setBeforeCommit((tx) => seen.push(tx.conn.inTransaction));
    t.db.write((tx) => {
      tx.conn
        .prepare(
          "insert into settings (key, value, updated_at, updated_by) values ('a', '1', 0, 'system')",
        )
        .run();
    });
    expect(seen).toEqual([true]);
    t.db.setBeforeCommit(() => {
      throw new Error('veto');
    });
    expect(() =>
      t.db.write((tx) => {
        tx.conn
          .prepare(
            "insert into settings (key, value, updated_at, updated_by) values ('b', '1', 0, 'system')",
          )
          .run();
      }),
    ).toThrow();
    expect(count()).toBe(1);
    t.db.setBeforeCommit(undefined);
  });

  it('runs afterCommit hooks only on commit', () => {
    const calls: string[] = [];
    t.db.write((tx) => tx.afterCommit(() => calls.push('committed')));
    expect(() =>
      t.db.write((tx) => {
        tx.afterCommit(() => calls.push('rolled back'));
        throw new Error('x');
      }),
    ).toThrow();
    expect(calls).toEqual(['committed']);
  });

  it('runs whenIdle hooks once the write ends, committed or rolled back, or at once when idle', () => {
    const calls: string[] = [];
    t.db.whenIdle(() => calls.push('idle'));
    t.db.write((tx) => {
      t.db.whenIdle(() => calls.push('after commit'));
      tx.afterCommit(() => calls.push('commit hook'));
      calls.push('in tx');
    });
    expect(() =>
      t.db.write(() => {
        t.db.whenIdle(() => t.db.write(() => calls.push('wrote after rollback')));
        throw new Error('x');
      }),
    ).toThrow('x');
    expect(calls).toEqual(['idle', 'in tx', 'commit hook', 'after commit', 'wrote after rollback']);
  });
});

/**
 * Holds `BEGIN IMMEDIATE` on `file` from another process, as L02 AC 24 describes (a foreign
 * process). A worker thread is not enough: it shares this process's file locks, so the test then
 * depends on SQLite's in-process lock bookkeeping instead of the OS lock a second app or a second
 * Core would hold, and on macOS the command was seen not to wait at all.
 *
 * The holder keeps the lock for `ms` from the moment it took it, and with `untilReleased` also
 * until `release()` is called (or this process goes away). It resolves only once the holder has
 * reported the lock taken. A plain timed hold is not enough for the failing case: the 3 s were
 * counted from the holder's `BEGIN`, so a runner that delivered "locked" late (seen on macOS CI)
 * left less than the 2 s busy timeout and the command succeeded.
 */
function holdWriteLock(
  file: string,
  ms: number,
  options: { untilReleased?: boolean } = {},
): Promise<{ done: Promise<void>; release: () => void }> {
  const source = `
    const Database = require(process.argv[1]);
    const conn = new Database(process.argv[2]);
    conn.exec('BEGIN IMMEDIATE');
    process.stdout.write('locked\\n');
    let timeUp = false;
    let told = process.argv[4] !== 'until-released';
    const maybeRelease = () => {
      if (!timeUp || !told || !conn.open) return;
      conn.exec('COMMIT');
      conn.close();
      process.stdin.destroy();
      process.stdout.write('released\\n');
    };
    // stdin ends when the test calls release() or when the test process exits.
    process.stdin.on('end', () => { told = true; maybeRelease(); });
    process.stdin.resume();
    setTimeout(() => { timeUp = true; maybeRelease(); }, Number(process.argv[3]));
  `;
  const driver = createRequire(import.meta.url).resolve('better-sqlite3');
  const mode = options.untilReleased ? 'until-released' : 'timed';
  const child = spawn(process.execPath, ['-e', source, driver, file, String(ms), mode], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const seen = (word: string) =>
    new Promise<void>((resolve, reject) => {
      let out = '';
      child.stdout.on('data', (chunk: Buffer) => {
        out += chunk.toString();
        if (out.includes(word)) resolve();
      });
      child.once('close', (code) => reject(new Error(`lock holder ended (${String(code)})`)));
    });
  const done = seen('released');
  // `done` is awaited by the caller; a failed holder also rejects `locked` first.
  done.catch(() => undefined);
  // A holder that already exited closed its end of the pipe; ending ours then is not an error.
  child.stdin.on('error', () => undefined);
  const release = () => child.stdin.end();
  return seen('locked').then(
    () => ({ done, release }),
    (error: unknown) => {
      release();
      throw error;
    },
  );
}

describe('durability and contention (L02 §5.2, §5.3)', () => {
  it('L02 AC 23: writeDurable runs its transaction only with synchronous=FULL', () => {
    const spy = vi.spyOn(t.db.conn, 'pragma');
    t.db.writeDurable(({ conn }) =>
      conn.prepare("insert into kernel_meta values ('d', '1', 0)").run(),
    );
    expect(spy.mock.calls.map((c) => c[0])).toEqual(['synchronous = FULL', 'synchronous = NORMAL']);
    spy.mockClear();
    t.db.write(({ conn }) => conn.prepare("insert into kernel_meta values ('e', '1', 0)").run());
    expect(spy).not.toHaveBeenCalled();
    expect(t.db.conn.pragma('synchronous', { simple: true })).toBe(1);
  });

  it('writeBatches commits every row in batches and yields between them', async () => {
    const rows = Array.from({ length: 1_200 }, (_, i) => i);
    const n = await t.db.writeBatches(
      rows,
      ({ conn }, i) => conn.prepare('insert into kernel_meta values (?, ?, 0)').run(`k${i}`, '1'),
      { size: 500 },
    );
    expect(n).toBe(1_200);
    expect(t.db.conn.prepare('select count(*) from kernel_meta').pluck().get()).toBe(1_200);
  });

  it('L02 AC 24: a foreign write lock held 1 s delays a command, which then succeeds', async () => {
    const { done } = await holdWriteLock(t.file, 1_000);
    t.db.write(({ conn }) => conn.prepare("insert into kernel_meta values ('w', '1', 0)").run());
    await done;
    expect(
      t.db.conn.prepare("select count(*) from kernel_meta where key = 'w'").pluck().get(),
    ).toBe(1);
  }, 60_000);

  it('L02 AC 24: a foreign write lock held 3 s fails the command with db.busy', async () => {
    // Held for 3 s and, whatever the runner's latency, until the command has failed: the lock
    // covers the command's whole 2 s busy wait.
    const lock = await holdWriteLock(t.file, 3_000, { untilReleased: true });
    try {
      expect(() =>
        t.db.write(({ conn }) =>
          conn.prepare("insert into kernel_meta values ('x', '1', 0)").run(),
        ),
      ).toThrow(expect.objectContaining({ code: 'db.busy' }));
    } finally {
      lock.release();
    }
    await lock.done;
    // The failed command left nothing behind; the lock gone, the same write goes through.
    t.db.write(({ conn }) => conn.prepare("insert into kernel_meta values ('x', '1', 0)").run());
  }, 60_000);

  it('runs whenIdle hooks only after every after-commit hook, even when an earlier hook writes', () => {
    const calls: string[] = [];
    let committed = false;
    t.db.write((tx) => {
      // An earlier hook (the change feed's listeners) writes; its write must not drain the outer
      // transaction's idle hooks before the later after-commit hook ran (the row-mac protocol and
      // the approval blocks read a "committed" flag set by such a hook).
      tx.afterCommit(() => t.db.write(() => calls.push('nested write')));
      t.db.whenIdle(() => calls.push(`idle sees committed=${String(committed)}`));
      tx.afterCommit(() => (committed = true));
    });
    expect(calls).toEqual(['nested write', 'idle sees committed=true']);
  });
});
