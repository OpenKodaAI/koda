import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  createIdGenerator,
  createLogger,
  FakeClock,
  KodaError,
  toIso,
  type LogRecord,
} from '../kernel';
import { createRedactor } from '../secrets';
import { writeZip } from '../storage';
import { createDiagnosticsExport, type ExportDeps } from './export';

const DAY = 86_400_000;
const SECRET = 'KODA-CANARY-SECRET';

function setup(
  over: Partial<ExportDeps> = {},
  answers: { path?: string | null; yes?: boolean } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'koda-export-'));
  const clock = new FakeClock();
  const data = join(root, 'data');
  const target = join(root, 'target');
  const dirs = {
    ...{ data, logs: join(data, 'logs'), tmp: join(data, 'tmp') },
    dumps: join(data, 'Crashpad'),
  };
  for (const dir of [dirs.logs, dirs.tmp, join(dirs.dumps, 'pending'), target])
    mkdirSync(dir, { recursive: true });
  const lines: LogRecord[] = [];
  const asked: { method: string; params: unknown }[] = [];
  const bridge = {
    call(method: string, params: unknown) {
      asked.push({ method, params });
      return Promise.resolve(
        method === 'os.confirm'
          ? { confirmed: answers.yes ?? true }
          : { path: answers.path === undefined ? target : answers.path },
      );
    },
  } as unknown as ExportDeps['bridge'];
  const run = createDiagnosticsExport({
    ...{ clock, dirs, bridge, writeZip, ids: createIdGenerator(clock) },
    logger: createLogger({ clock, sinks: [(line) => void lines.push(line)] }),
    monitor: {
      samples: () => [],
      slow: () => [{ at: toIso(clock.now()), kind: 'sql', name: 'SELECT 1', ms: 40 }],
      marks: () => [{ name: 'interactive', atMs: 12 }],
    },
    about: () => Promise.resolve({ version: '1.0.0', dataDir: '/home/ana/.config/koda' }),
    redact: (text) => text.replaceAll(SECRET, '[redacted]'),
    homes: () => ['/home/ana'],
    redeem: (token) => {
      if (token !== 'grant') throw new KodaError('path.grant_invalid');
      return { path: target, kind: 'directory' };
    },
    ...over,
  });
  const log = (ago: number, text: string) => {
    const name = `core-${toIso(clock.now() - ago * DAY).slice(0, 10)}.jsonl`;
    writeFileSync(join(dirs.logs, name), text);
    return `logs/${name}`;
  };
  const dump = (name: string, ago: number) => {
    const file = join(dirs.dumps, 'pending', name);
    writeFileSync(file, 'MDMP memory of the process');
    const at = (clock.now() - ago * DAY) / 1_000;
    utimesSync(file, at, at);
  };
  return { clock, root, dirs, target, run, log, dump, lines, asked };
}
const here = { destination: { pick: true as const }, includeCrashDumps: false };

describe('export of diagnostics', () => {
  it('L29 AC 15: holds the build, the speed and three days of logs, without a secret, the home folder or a dump', async () => {
    const t = setup();
    const line = JSON.stringify({ msg: 'open', path: '/home/ana/work/x', key: SECRET });
    const names = [2, 1, 0].map((ago) => t.log(ago, `${line}\n${line}\n`));
    t.log(3, 'too old\n');
    writeFileSync(join(t.dirs.logs, 'notes.txt'), 'not a log');
    t.dump('one.dmp', 0);
    const { path, files } = await t.run(here, 'window');
    expect(files).toEqual(['about.json', 'perf.json', ...names]);
    expect(path).toMatch(/koda-diagnostics-\d{8}T\d{6}\.zip$/);
    const zip = readFileSync(path, 'latin1');
    expect(zip).not.toMatch(/KODA-CANARY|\/home\/ana|MDMP|too old|not a log/);
    expect(zip.split('"path":"~/work/x","key":"[redacted]"')).toHaveLength(7);
    expect(zip).toContain('"dataDir": "~/.config/koda"');
    expect(zip).toContain('"name": "SELECT 1"');
    expect(zip).toContain('"name": "interactive"');
    // Without dumps there is no risk to agree to.
    expect(t.asked.map(({ method }) => method)).toEqual(['os.pickFolder']);
    expect([readdirSync(t.target), readdirSync(t.dirs.tmp)]).toEqual([
      [path.split(/[\\/]/).at(-1)],
      [],
    ]);
  });

  it.each([
    ['plain letters', 'plainKEY-12345678'],
    ['a quote and a backslash', 'Tr"ub4dor\\&3-horse'],
    ['several lines', '{\n  "type": "service_account"\n}'],
  ])('L29 AC 15, §5.9.1: no file has a secret with %s', async (_what, secret) => {
    const hide = (text: string) => text.replaceAll(secret, '[redacted]');
    const t = setup({
      redact: hide,
      about: () => Promise.resolve({ version: secret, [secret]: 1 }),
      monitor: {
        samples: () => [],
        slow: () => [{ at: toIso(0), kind: 'sql', name: `x ${secret}`, ms: 40 }],
        marks: () => [],
      },
    });
    const line = JSON.stringify({ msg: 'refused', error: { message: `407 for ${secret} at /x` } });
    t.log(0, `${line}\ncut line for ${secret.split('\n')[0]}\n`);
    const zip = readFileSync((await t.run(here, 'window')).path, 'latin1');
    expect(zip).toContain('{"msg":"refused","error":{"message":"407 for [redacted] at /x"}}');
    expect(zip).toContain('"name": "x [redacted]"');
    expect(zip).toContain('"version": "[redacted]"');
    expect(zip).toContain('"[redacted]": 1');
    expect(zip).not.toContain(JSON.stringify(secret).slice(1, -1));
  });

  it('L29 §5.9.1: a file that cannot be written ends the export and not the Core', async () => {
    let tmp = '';
    const t = setup({
      // The disk goes away between the first file and the logs.
      about() {
        rmSync(tmp, { recursive: true });
        return Promise.resolve({});
      },
    });
    tmp = t.dirs.tmp;
    t.log(0, `${JSON.stringify({ msg: 'a line' })}\n`.repeat(3));
    await expect(t.run(here, 'window')).rejects.toMatchObject({
      ...{ code: 'app.export_failed', detail: 'ENOENT' },
    });
    expect(readdirSync(t.target)).toEqual([]);
  });

  it('L29 AC 15: a line that is cut is cleaned as text, and a name can make a secret', async () => {
    const redactor = createRedactor();
    redactor.addSecret('one', 'Key', 'api-key', SECRET);
    const t = setup({ redact: (text) => redactor.redact(text).text });
    t.log(0, `{"msg":"half ${SECRET}\n{"headers":{"authorization":"Basic YWJjOmRlZg"},"n":1}\n`);
    const zip = readFileSync((await t.run(here, 'window')).path, 'latin1');
    expect(zip).toContain('{"msg":"half [secret:Key]\n');
    expect(zip).toContain('"authorization":"[redacted:authorization]"},"n":1}');
    expect(zip).not.toMatch(/KODA-CANARY|YWJj/);
  });

  it('L29 AC 15: dumps come only after a yes to privacy.export_dumps_risk, and only of seven days', async () => {
    const t = setup();
    t.dump('new.dmp', 6);
    t.dump('old.dmp', 8);
    writeFileSync(join(t.dirs.dumps, 'pending', 'new.meta'), 'x');
    if (process.platform !== 'win32')
      symlinkSync(join(t.dirs.dumps, 'pending', 'new.dmp'), join(t.dirs.dumps, 'pending', 'l.dmp'));
    const { files, path } = await t.run({ ...here, includeCrashDumps: true }, 'window');
    expect(files).toEqual(['about.json', 'perf.json', 'crash-dumps/new.dmp']);
    expect(readFileSync(path, 'latin1')).toContain('MDMP memory');
    expect(t.asked.at(-1)).toEqual({
      method: 'os.confirm',
      params: {
        titleKey: 'privacy.export_dumps_title',
        detailKey: 'privacy.export_dumps_risk',
      },
    });
  });

  it('L29 AC 15: a "no" to either question writes nothing', async () => {
    const no = setup({}, { yes: false });
    no.dump('new.dmp', 1);
    await expect(no.run({ ...here, includeCrashDumps: true }, 'w')).rejects.toMatchObject({
      code: 'rpc.cancelled',
    });
    const closed = setup({}, { path: null });
    await expect(closed.run(here, 'w')).rejects.toMatchObject({ code: 'rpc.cancelled' });
    expect([readdirSync(no.target), readdirSync(closed.target)]).toEqual([[], []]);
  });

  it('L29 §3: takes the folder of a grant, and no file', async () => {
    const t = setup();
    expect((await t.run({ ...here, destination: 'grant' as never }, 'w')).files).toHaveLength(2);
    expect(t.asked).toEqual([]);
    await expect(t.run({ ...here, destination: 'used' as never }, 'w')).rejects.toMatchObject({
      code: 'path.grant_invalid',
    });
    const file = setup({ redeem: () => ({ path: '/tmp/x.zip', kind: 'file' }) });
    await expect(file.run({ ...here, destination: 'grant' as never }, 'w')).rejects.toMatchObject({
      code: 'path.grant_invalid',
    });
  });

  it.each(['ENOSPC', 'EACCES'])(
    'L29 §5.9.1: %s in the middle leaves nothing behind',
    async (code) => {
      const t = setup({
        async writeZip(dest, entries) {
          await writeZip(dest, entries);
          throw Object.assign(new Error(`${code}: ${dest}`), { code });
        },
      });
      t.log(0, 'line\n');
      await expect(t.run(here, 'w')).rejects.toMatchObject({
        code: 'app.export_failed',
        detail: code,
      });
      expect([readdirSync(t.target), readdirSync(t.dirs.tmp)]).toEqual([[], []]);
      // The path is of the person, so the log gets the code alone.
      expect(t.lines.map(({ msg, code: told }) => [msg, told])).toEqual([
        ['diagnostics.export_failed', code],
      ]);
      expect(JSON.stringify(t.lines)).not.toContain(t.root);
    },
  );

  it('L29 §5.9.1: a folder that is gone, or is the one of Koda, is refused', async () => {
    const gone = setup();
    rmSync(gone.target, { recursive: true });
    await expect(gone.run(here, 'w')).rejects.toMatchObject({ code: 'app.export_failed' });
    expect(existsSync(gone.target)).toBe(false);
    const own = setup();
    await expect(exportInto(own, own.dirs.logs)).rejects.toMatchObject({
      code: 'app.export_failed',
      detail: 'data folder',
    });
  });

  it('L29 §5.9.1: two copies in one second are two files', async () => {
    const t = setup();
    const [a, b] = [await t.run(here, 'w'), await t.run(here, 'w')];
    expect(a.path).not.toBe(b.path);
    expect(readdirSync(t.target)).toHaveLength(2);
  });
});

/** The same data folder, with another answer of the dialog. */
function exportInto(t: ReturnType<typeof setup>, path: string) {
  const bridge = { call: () => Promise.resolve({ path }) } as unknown as ExportDeps['bridge'];
  return createDiagnosticsExport({
    ...{ clock: t.clock, dirs: t.dirs, bridge, writeZip: vi.fn() },
    ids: createIdGenerator(t.clock),
    logger: createLogger({ clock: t.clock, sinks: [] }),
    monitor: { samples: () => [], slow: () => [], marks: () => [] },
    about: () => Promise.resolve({}),
    redact: (text) => text,
    homes: () => [],
    redeem: () => ({ path, kind: 'directory' }),
  })(here, 'w');
}
