import type * as NodeFs from 'node:fs';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { RESTORE_REQUEST_FILE, type RestoreRequest } from '@koda/contracts/restore-request';
import { openTestCore } from '../api/testing';
import { MIGRATIONS } from '../db';
import { WentBack } from '../kernel';
import { tempDir, testKernel } from '../kernel/testing';

/** Called before each step that changes a file, with the name of the step. */
const watch = vi.hoisted(() => ({ before: undefined as ((step: string) => void) | undefined }));

vi.mock('node:fs', async (original) => {
  const real = await original<typeof NodeFs>();
  const names = ['renameSync', 'rmSync', 'copyFileSync', 'writeFileSync', 'mkdtempSync'] as const;
  const watched = Object.fromEntries(
    names.map((name) => [
      name,
      (...args: unknown[]) => {
        const { before } = watch;
        watch.before = undefined;
        before?.(name);
        try {
          return (real[name] as (...rest: unknown[]) => unknown)(...args);
        } finally {
          watch.before = before;
        }
      },
    ]),
  );
  return { ...real, ...watched, default: { ...real, ...watched } };
});

const extra = {
  id: '20990101000000_test_next',
  sql: 'CREATE TABLE next_version (id TEXT PRIMARY KEY NOT NULL) STRICT;',
};
const NEW = [...MIGRATIONS, extra];
const REQUESTED = '2026-12-11T10:00:00.000Z';

let kernel: ReturnType<typeof testKernel>;
let data: ReturnType<typeof tempDir>;
let said: string[];

beforeEach(() => {
  kernel = testKernel();
  data = tempDir();
  said = [];
  onTestFinished(() => {
    watch.before = undefined;
    data.cleanup();
  });
});

const start = (version: string, dir = data.path, free?: number) =>
  openTestCore({ appVersion: version }, dir, {
    ports: {
      clock: kernel.clock,
      ids: kernel.ids,
      migrations: version === '1.0.0' ? MIGRATIONS : NEW,
      freeDiskBytes: () => free,
      bootProgress: ({ phase, step, of }) => said.push(`${phase} ${step}/${of}`),
    },
  });
const theme = (version: string, dir = data.path) => {
  const core = start(version, dir);
  try {
    return core.core.settings.get('theme');
  } finally {
    core.close();
  }
};
const names = (dir = data.path) =>
  readdirSync(join(dir, 'backups')).filter((name) => name.endsWith('.db'));
const requested = (dir = data.path) => existsSync(join(dir, RESTORE_REQUEST_FILE));

/** 1.0.0 with theme `dark`, then the update to 2.0.0, where the theme became `light`. */
function updated(): RestoreRequest & { op: 'go-back' } {
  const a = start('1.0.0');
  a.core.settings.set('theme', 'dark', 'system');
  a.close();
  kernel.clock.advance(60_000);
  const b = start('2.0.0');
  b.core.settings.set('theme', 'light', 'system');
  b.close();
  const [backup = ''] = names();
  expect(backup).toMatch(/^pre-update-1\.0\.0-/);
  return { op: 'go-back', backup, leaving: '2.0.0', requestedAt: REQUESTED };
}
const ask = (request: unknown) =>
  writeFileSync(join(data.path, RESTORE_REQUEST_FILE), JSON.stringify(request));

it('L29 AC 14: go back puts the copy in place, keeps the other one, and ends instead of migrating', () => {
  ask(updated());
  expect(() => start('2.0.0')).toThrow(WentBack);
  expect(names()).toContain('rolled-back-2.0.0-20261211T100000000Z.db');
  // Opened again before the earlier version is installed: still nothing is changed.
  expect(() => start('2.0.0')).toThrow(WentBack);
  expect(names()).toHaveLength(2);
  expect(theme('1.0.0')).toBe('dark');
  expect(requested()).toBe(false);
  const kept = new Database(join(data.path, 'backups/rolled-back-2.0.0-20261211T100000000Z.db'));
  expect(kept.prepare("select value from settings where key = 'theme'").pluck().get()).toBe(
    '"light"',
  );
  kept.close();
});

it('L29 AC 14: a cut at every step of going back leaves data that starts, and nothing is lost', () => {
  ask(updated());
  const cuts = tempDir();
  onTestFinished(() => cuts.cleanup());
  const steps: string[] = [];
  watch.before = (step) => {
    const to = join(cuts.path, String(steps.length));
    cpSync(data.path, to, { recursive: true });
    steps.push(step);
  };
  expect(() => start('2.0.0')).toThrow(WentBack);
  watch.before = undefined;
  expect(steps.length).toBeGreaterThan(8);
  for (const [index, step] of steps.entries()) {
    const dir = join(cuts.path, String(index));
    // The lock of the process that was killed names one that lives: this test.
    for (const name of readdirSync(dir)) if (name.includes('lock')) rmSync(join(dir, name));
    const at = `cut ${index} before ${step}`;
    expect(() => start('2.0.0', dir), at).toThrow(WentBack);
    expect(
      names(dir).filter((name) => name.startsWith('rolled-back-')),
      at,
    ).toHaveLength(1);
    expect(theme('1.0.0', dir), at).toBe('dark');
    const kept = new Database(join(dir, 'backups/rolled-back-2.0.0-20261211T100000000Z.db'));
    const value = kept.prepare("select value from settings where key = 'theme'").pluck().get();
    kept.close();
    expect(value, at).toBe('"light"');
  }
});

const kept = (dir = data.path) => names(dir).filter((name) => name.startsWith('rolled-back-'));

it('L29 AC 14: a failure at any step ends the request without a trace, or the next start ends it', () => {
  ask(updated());
  const tries = tempDir();
  onTestFinished(() => tries.cleanup());
  const outcomes: string[] = [];
  // Past the last step nothing fails, and the first start says so.
  for (let index = 0, over = false; !over; index += 1) {
    const dir = join(tries.path, String(index));
    cpSync(data.path, dir, { recursive: true });
    let left = index;
    over = true;
    watch.before = (step) => {
      if (left-- > 0) return;
      watch.before = undefined;
      over = false;
      throw Object.assign(new Error(`failed ${index} ${step}`), { code: 'EIO' });
    };
    expect(() => start('2.0.0', dir)).toThrow();
    watch.before = undefined;
    for (const name of readdirSync(dir)) if (name.includes('lock')) rmSync(join(dir, name));
    const at = `failure ${index}`;
    if (requested(dir)) {
      outcomes.push('goes on');
      expect(() => start('2.0.0', dir), at).toThrow(WentBack);
      expect(kept(dir), at).toHaveLength(1);
      expect(theme('1.0.0', dir), at).toBe('dark');
    } else {
      outcomes.push('ended');
      expect(kept(dir), at).toEqual([]);
      expect(theme('2.0.0', dir), at).toBe('light');
    }
  }
  expect(new Set(outcomes)).toEqual(new Set(['goes on', 'ended']));
});

it('R5668: main learns that a restore copies databases, and when it is over', () => {
  ask(updated());
  said = [];
  // The version that is left ends before the database opens.
  expect(() => start('2.0.0')).toThrow(WentBack);
  expect(said).toEqual(['recovery 0/1']);
  said = [];
  expect(theme('1.0.0')).toBe('dark');
  expect(said).toEqual(['recovery 0/1', 'recovery 1/1']);
  said = [];
  start('1.0.0').close();
  expect(said).toEqual([]);
});

it('L29 §5.5: a version that would change nothing goes on with the copy', () => {
  const request = updated();
  // The dialog of the earlier version, installed over a database that is too new for it.
  ask(request);
  expect(theme('1.0.0')).toBe('dark');
  expect(requested()).toBe(false);
});

it('L29 §5.5: a newer version than the one that was left starts, and may change the copy', () => {
  ask(updated());
  expect(() => start('2.0.0')).toThrow(WentBack);
  expect(theme('2.0.1')).toBe('dark');
  expect(requested()).toBe(false);
});

it.each([
  ['a copy that is gone', 'pre-update-0.9.0-20260101T000000000Z.db', 'update.no_recovery'],
  ['a damaged copy', 'pre-update-0.9.1-20260101T000000000Z.db', 'db.corrupt'],
])('L29 AC 14: %s ends the request, and the next start is as before', (_, backup, code) => {
  const request = updated();
  writeFileSync(join(data.path, 'backups/pre-update-0.9.1-20260101T000000000Z.db'), 'no database');
  ask({ ...request, backup });
  expect(() => start('2.0.0')).toThrow(code);
  expect(requested()).toBe(false);
  // Main takes such a copy as the sign that the earlier data are back.
  expect(kept()).toEqual([]);
  expect(theme('2.0.0')).toBe('light');
});

it('L29 AC 14: without space for both copies nothing is moved', () => {
  ask(updated());
  expect(() => start('2.0.0', data.path, 1024)).toThrow('storage.disk_full');
  expect(names()).toHaveLength(1);
  expect(theme('2.0.0')).toBe('light');
});

it('L29 §7: a request with a path in the name of the copy is no request', () => {
  const request = updated();
  mkdirSync(join(data.path, 'backups/manual'), { recursive: true });
  ask({ ...request, backup: `../${request.backup}` });
  expect(theme('2.0.0')).toBe('light');
  expect(requested()).toBe(false);
});

it('L02 §3: the update stores storage.migrated once, and a new database none', () => {
  const moves = () => {
    const db = new Database(join(data.path, 'koda.db'), { readonly: true });
    const rows = db.prepare("select payload from events where name = 'storage.migrated'").pluck();
    const all = rows.all().map((row) => JSON.parse(String(row)) as unknown);
    db.close();
    return all;
  };
  start('1.0.0').close();
  expect(moves()).toEqual([]);
  start('2.0.0').close();
  start('2.0.0').close();
  expect(moves()).toEqual([{ from: MIGRATIONS.at(-1)?.id, to: extra.id, ms: 0 }]);
});

it('L02 §5.8: an old copy that is restored later does not take the place of the one to go back to', () => {
  const { backup } = updated();
  mkdirSync(join(data.path, 'backups/manual'), { recursive: true });
  cpSync(
    join(data.path, 'backups', backup),
    join(data.path, 'backups/manual/manual-20270101T000000000Z.db'),
  );
  kernel.clock.advance(60_000);
  ask({ op: 'restore-latest', requestedAt: REQUESTED });
  expect(theme('2.0.0')).toBe('dark');
  expect(names()).toEqual([backup]);
});
