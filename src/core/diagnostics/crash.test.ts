import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createIdGenerator, createLogger, FakeClock, KodaError, type LogRecord } from '../kernel';
import { createCrashReporter, type CrashFacts } from './crash';

const ROOT = join(import.meta.dirname, '../../..');
const CANARY = 'KODA-CANARY';

function setup(over: Partial<CrashFacts> = {}) {
  const clock = new FakeClock();
  const lines: LogRecord[] = [];
  const outbox = join(mkdtempSync(join(tmpdir(), 'koda-core-crash-')), 'crash', 'outbox');
  const reporter = createCrashReporter({
    ...{ clock, ids: createIdGenerator(clock), enabled: () => true, outbox, root: ROOT },
    logger: createLogger({ clock, sinks: [(line) => void lines.push(line)] }),
    build: {
      ...{ version: '1.0.0', channel: 'stable', track: 'signed', contractVersion: '0.12.0' },
      schemaVersion: '20260101000000_core_kernel',
    },
    system: { platform: 'linux', release: '6.8.0', arch: 'x64', node: '24.1.0' },
    safeMode: true,
    ...over,
  });
  const files = () => (existsSync(outbox) ? readdirSync(outbox) : []);
  return { clock, reporter, outbox, files, lines };
}

/** An error as it comes from a module that had content in its hands. */
function broken(): Error {
  const error = new KodaError('db.corrupt', {
    detail: `${CANARY} in /home/${CANARY}/x`,
    params: { path: CANARY },
  });
  return Object.assign(error, { input: { text: CANARY }, sql: `SELECT '${CANARY}'` });
}

describe('crash report of the Core', () => {
  it('L29 AC 16: an error that ends the Core becomes one report with its code and its frames', () => {
    const t = setup();
    t.clock.advance(700_000);
    t.reporter.crashed(broken());
    const [file = ''] = t.files();
    expect(t.files()).toHaveLength(1);
    expect(file).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}\.json$/);
    const text = readFileSync(join(t.outbox, file), 'utf8');
    const event = JSON.parse(text.split('\n')[2] ?? '') as {
      contexts: { koda: unknown };
      tags: unknown;
      exception: { values: [{ stacktrace: { frames: unknown[] } }] };
    };
    expect(event).toMatchObject({
      contexts: { koda: { process: 'core', uptime: '10-60m' } },
      tags: { safeMode: 'true', schemaVersion: '20260101000000_core_kernel' },
      exception: { values: [{ type: 'KodaError', value: 'db.corrupt' }] },
    });
    expect(event.exception.values[0].stacktrace.frames.at(-1)).toMatchObject({
      function: 'broken',
      filename: 'src/core/diagnostics/crash.test.ts',
    });
    expect(text + JSON.stringify(t.lines)).not.toContain(CANARY);
    if (process.platform !== 'win32') {
      expect(statSync(t.outbox).mode & 0o777).toBe(0o700);
      expect(statSync(join(t.outbox, file)).mode & 0o777).toBe(0o600);
    }
  });

  it('L02 AC 30: with the setting off the outbox gets nothing, and the log still has the error', () => {
    for (const over of [{ enabled: () => false }, { outbox: undefined }]) {
      const t = setup(over);
      t.reporter.crashed(broken());
      expect(existsSync(t.outbox)).toBe(false);
      expect(t.lines.map(({ msg }) => msg)).toEqual(['core.uncaught']);
      expect(t.lines[0]?.['report']).toContain('db.corrupt');
    }
  });

  it('L29 §5.9.2: a Core that cannot read its setting any more sends nothing and does not throw', () => {
    const t = setup({
      enabled: () => {
        throw new Error('The database connection is not open');
      },
    });
    t.reporter.crashed(broken());
    expect(t.files()).toEqual([]);
    const full = setup({ outbox: join(import.meta.filename, 'outbox') });
    expect(() => full.reporter.crashed('text')).not.toThrow();
  });

  it('L29 §2: a Core that crashes in a circle stops at 50 reports', () => {
    const t = setup();
    for (let round = 0; round < 60; round += 1) t.reporter.crashed(broken());
    expect(t.files()).toHaveLength(50);
    writeFileSync(join(t.outbox, 'x.json.tmp'), '');
    t.reporter.crashed(broken());
    expect(t.files()).toHaveLength(51);
  });

  it('L29 §5.9.2: the example is made by the same builder, and is not put into the outbox', () => {
    const t = setup();
    const text = t.reporter.preview();
    expect(text.split('\n')).toHaveLength(4);
    expect(JSON.parse(text.split('\n')[2] ?? '')).toMatchObject({
      ...{ release: 'koda@1.0.0', user: null },
      exception: { values: [{ type: 'KodaError', value: 'core.internal' }] },
    });
    expect(t.files()).toEqual([]);
  });
});
