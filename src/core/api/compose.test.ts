import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS } from '../db';
import { SCHEMA_HEAD } from '../db/testing';
import { tempDir, testKernel } from '../kernel/testing';
import { openCore } from './compose';
import { fakeOsUser, openTestCore } from './testing';

describe('openCore', () => {
  it.each(['close', 'crash'] as const)(
    'L28 AC 9: catches a planted parent marker before %s cleanup',
    (mode) => {
      const dir = tempDir();
      try {
        const t = openTestCore({}, dir.path);
        const key = Object.keys(process.env).find((name) =>
          name.startsWith('KODA_FIXTURE_PARENT_'),
        );
        const marker = key ? process.env[key] : undefined;
        if (marker) writeFileSync(join(dir.path, 'fixture'), marker);
        expect(() => t[mode]()).toThrow('L28 I2: synthetic marker in file');
        expect(key && Object.hasOwn(process.env, key)).toBe(false);
      } finally {
        dir.cleanup();
      }
    },
  );

  it('refuses a second Core on the same data dir and writes nothing (L01 §10.2)', () => {
    const first = openTestCore();
    const boots = first.core.settings.all();
    expect(() => openTestCore({}, first.dataDir)).toThrow(
      expect.objectContaining({ code: 'core.datadir_locked' }),
    );
    expect(first.core.settings.all()).toEqual(boots);
    first.close();
  });

  it('keeps the instance id across restarts and records clean shutdowns', () => {
    const dir = tempDir();
    const a = openTestCore({}, dir.path);
    const id = a.core.hello('local-desktop').instanceId;
    a.core.close();
    const b = openTestCore({}, dir.path);
    expect(b.core.hello('local-desktop').instanceId).toBe(id);
    expect(b.sink.records.some((r) => r.msg === 'previous shutdown was not clean')).toBe(false);
    b.core.close();
    dir.cleanup();
  });

  it('notices a previous unclean shutdown', () => {
    const dir = tempDir();
    openTestCore({}, dir.path).core.close();
    // Simulate a crash: the last boot never reached the clean-shutdown path.
    const raw = new Database(join(dir.path, 'koda.db'));
    raw
      .prepare("update kernel_meta set value = '\"running\"' where key = 'boot.lastShutdown'")
      .run();
    raw.close();
    const b = openTestCore({}, dir.path);
    expect(b.sink.records.some((r) => r.msg === 'previous shutdown was not clean')).toBe(true);
    b.core.close();
    dir.cleanup();
  });

  it.each([
    ['the pre-migrate backup', '1.2.3', 'backups/pre-migrate', `_${SCHEMA_HEAD}_1.2.3.db`],
    // Another version is an update, and its copy is the one that a person can go back to (§5.8).
    ['the copy before an update', '1.2.4', 'backups', '1.2.3'],
  ])('names %s with the app version from the Core config (L02 §5.4)', (_, now, folder, name) => {
    const dir = tempDir();
    openTestCore({ appVersion: '1.2.3' }, dir.path).core.close();
    const extra = {
      id: '20270101000000_test_extra',
      sql: 'CREATE TABLE extra (id TEXT PRIMARY KEY NOT NULL) STRICT;',
    };
    const core = openCore(
      {
        flavour: 'headless',
        dataDir: dir.path,
        coreEpoch: 1,
        appVersion: now,
        safeMode: false,
        logLevel: 'debug',
      },
      {
        ...testKernel(),
        runtime: { platform: 'linux', node: '22.0.0' },
        freeDiskBytes: () => undefined,
        osUser: fakeOsUser(),
        migrations: [...MIGRATIONS, extra],
      },
    );
    core.close();
    const backups = readdirSync(join(dir.path, folder)).filter((file) => file.endsWith('.db'));
    expect(backups).toEqual([expect.stringContaining(name)]);
    dir.cleanup();
  });

  it('sends boot.progress for the backup and as each migration starts (L01 §5.2 step 5, §3.6)', () => {
    const dir = tempDir();
    const config = {
      flavour: 'headless' as const,
      dataDir: dir.path,
      coreEpoch: 1,
      appVersion: '1.2.3',
      safeMode: false,
      logLevel: 'debug' as const,
    };
    const extra = ['20270101000000_test_one', '20270102000000_test_two'].map((id) => ({
      id,
      sql: `CREATE TABLE ${id.slice(15)} (id TEXT PRIMARY KEY NOT NULL) STRICT;`,
    }));
    let boot = 0;
    const open = (migrations = MIGRATIONS) => {
      const sent: unknown[] = [];
      boot += 1;
      openCore(config, {
        ...testKernel(Date.UTC(2026, 0, boot)),
        runtime: { platform: 'linux', node: '22.0.0' },
        freeDiskBytes: () => undefined,
        osUser: fakeOsUser(),
        migrations,
        bootProgress: (p) => sent.push(p),
      }).close();
      return sent;
    };
    // A new database: no backup, every migration a step.
    const fresh = open();
    expect(fresh).toHaveLength(MIGRATIONS.length + 1);
    expect(fresh[0]).toEqual({ phase: 'migrate', step: 0, of: MIGRATIONS.length });
    // The last one says that the steps are over.
    const all = MIGRATIONS.length;
    expect(fresh.at(-2)).toEqual({ phase: 'migrate', step: all - 1, of: all });
    expect(fresh.at(-1)).toEqual({ phase: 'migrate', step: all, of: all });
    // An existing database: the backup first, then each pending migration as it starts.
    expect(open([...MIGRATIONS, ...extra])).toEqual([
      { phase: 'backup', step: 0, of: 1 },
      { phase: 'migrate', step: 0, of: 2 },
      { phase: 'migrate', step: 1, of: 2 },
      { phase: 'migrate', step: 2, of: 2 },
    ]);
    // Nothing pending: no progress at all.
    expect(open([...MIGRATIONS, ...extra])).toEqual([]);
    dir.cleanup();
  });
});
