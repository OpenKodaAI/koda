import { existsSync, mkdirSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { sandboxOrSkip, tempDir } from '../../kernel/testing';
import { desktopFixture, turn } from './m4-fixture';

/** What runs leave on the disk of a composed desktop, and where they may write (L02 §5.1, §5.7). */

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
const DAY = 86_400_000;
type Desktop = Awaited<ReturnType<typeof desktop>>;

/** The last line that a command printed in a run of its own, after a yes. */
async function shell(t: Desktop, command: string) {
  const { conversationId } = await t.chat();
  await t.load([
    turn([{ toolCall: { name: 'shell', args: { command } } }]),
    turn([{ text: 'Done' }]),
  ]);
  const { value } = await t.client.sessions.send({
    conversationId,
    text: 'Go',
    uploadIds: [],
    delivery: 'queue',
  });
  await t.waitForRun(value.runId, 'waiting_approval');
  const [asked] = (await t.client.approvals.list({ state: 'pending' })).items;
  if (!asked) throw new Error('nothing was asked');
  await t.client.approvals.answer({ approvalId: asked.id, answer: 'allow-once' });
  await t.waitForRun(value.runId);
  const said = t.db
    .prepare('select result_preview from tool_calls where run_id = ?')
    .pluck()
    .get(value.runId) as string;
  return { said, runId: value.runId, dataDir: dirname(t.db.name) };
}

it.skipIf(process.platform === 'win32')(
  'L02 AC 1, L09 §5.10: a sandboxed command writes into its own temporary folder and its package cache, outside of the data',
  async (ctx) => {
    const t = await desktop(undefined, process.platform);
    const { sandbox } = await t.client.guardrails.state({});
    sandboxOrSkip(
      sandbox.some(({ status }) => status === 'active'),
      ctx,
    );
    const { said, dataDir } = await shell(
      t,
      'f=$(mktemp "$TMPDIR/x.XXXXXX") && echo one > "$f" && cat "$f"; mkdir -p "$npm_config_cache" && echo two > "$npm_config_cache/x" && cat "$npm_config_cache/x"; echo "at $TMPDIR"',
    );
    expect(said).toMatch(/^one\ntwo\nat /);
    const folder = /at (.*)/.exec(said)?.[1] ?? '';
    expect(relative(dataDir, folder)).toMatch(/^\.\./);
  },
);

it.runIf(process.platform === 'linux')(
  'L09 §5.10: a command of a run that began before the sandbox answered waits for the answer',
  async (ctx) => {
    // The computer is slow, or has just started: `bwrap` needs a second and a half.
    const tools = tempDir('koda-slow-bwrap-');
    onTestFinished(tools.cleanup);
    const path = process.env['PATH'] ?? '';
    writeFileSync(
      join(tools.path, 'bwrap'),
      `#!/bin/sh\nPATH='${path}'\ncase $* in *--unshare-pid*/bin/true) sleep 1.5 ;; esac\nexec bwrap "$@"\n`,
      { mode: 0o755 },
    );
    vi.stubEnv('PATH', `${tools.path}:${path}`);
    onTestFinished(() => void vi.unstubAllEnvs());
    const t = await desktop(undefined, process.platform);
    const { said } = await shell(t, 'touch one && echo one');
    const { sandbox } = await t.client.guardrails.state({});
    sandboxOrSkip(
      sandbox.some(({ status }) => status === 'active'),
      ctx,
    );
    expect(said).toMatch(/^one/);
  },
);

it('L02 AC 1, §5.7: what a run left is removed a day after its end, never while a program of it is there', async () => {
  const t = await desktop();
  const { conversationId } = await t.chat();
  const ended = async () => {
    await t.load([turn([{ text: 'Done' }])]);
    const { value } = await t.client.sessions.send({
      conversationId,
      text: 'Go',
      uploadIds: [],
      delivery: 'queue',
    });
    await t.waitForRun(value.runId);
    return value.runId;
  };
  const [first, held] = [await ended(), await ended()];
  const root = join(
    t.temp,
    readdirSync(t.temp).find((name) => /^koda-[0-9a-f]+$/.test(name)) ?? '',
  );
  const folder = (...parts: string[]) => join(root, ...parts);
  const make = (at: number, ...parts: string[]) => {
    mkdirSync(folder(...parts), { recursive: true });
    writeFileSync(folder(...parts, 'file'), 'x');
    utimesSync(folder(...parts), new Date(at), new Date(at));
  };
  make(t.clock.now(), first);
  make(t.clock.now(), held);
  make(t.clock.now(), 'run_nobody');
  make(t.clock.now() - 15 * DAY, 'cache', 'old');
  make(t.clock.now() - 13 * DAY, 'cache', 'used');
  t.db
    .prepare(
      `insert into processes (id, owner, run_id, pid, command_hash, boot_id, started_at)
       values ('prc_held', 'runtime', ?, 1, 'x', '0', 0)`,
    )
    .run(held);
  const sweep = async () => {
    t.db.exec("update jobs set run_at = 0 where kind = 'storage.runFolders' and status = 'queued'");
    t.clock.advance(60_000);
    await expect
      .poll(() =>
        t.db
          .prepare(
            "select count(*) from jobs where kind = 'storage.runFolders' and run_at = 0 and status <> 'done'",
          )
          .pluck()
          .get(),
      )
      .toBe(0);
  };
  await sweep();
  expect(existsSync(folder(first, 'file'))).toBe(true);
  expect(existsSync(folder('run_nobody'))).toBe(false);
  expect(readdirSync(folder('cache'))).toEqual(['used']);
  t.db.prepare('update runs set ended_at = ended_at - ?').run(DAY + 1);
  await sweep();
  expect([existsSync(folder(first)), existsSync(folder(held, 'file'))]).toEqual([false, true]);
  t.db.prepare("update processes set ended_at = 1 where id = 'prc_held'").run();
});

it('L02 §5.7, L08 §5.7: once a day the old logs, pictures and deleted files go; deleted artifacts have their own 30 days', async () => {
  const t = await desktop();
  const data = dirname(t.db.name);
  const day = (ago: number) => new Date(t.clock.now() - ago * DAY).toISOString().slice(0, 10);
  for (const ago of [0, 13, 16]) writeFileSync(join(data, 'logs', `core-${day(ago)}.jsonl`), '{}');
  const deleted = (run: string, ago: number) => {
    const entry = join(data, 'trash', run, 'one');
    mkdirSync(entry, { recursive: true });
    const meta = { original: '/x', trashedAt: t.clock.now() - ago * DAY };
    writeFileSync(join(entry, '.koda-trash.json'), JSON.stringify(meta));
  };
  deleted('run_old', 8);
  deleted('run_new', 6);
  const artifact = join(data, 'trash', 'artifacts', 'art_1');
  mkdirSync(artifact, { recursive: true });
  writeFileSync(join(artifact, 'content'), 'x');
  t.db.exec("update jobs set run_at = 0 where kind = 'storage.retention'");
  t.clock.advance(60_000);
  await expect.poll(() => existsSync(join(data, 'trash', 'run_old'))).toBe(false);
  expect(readdirSync(join(data, 'trash')).sort()).toEqual(['artifacts', 'run_new']);
  await expect
    .poll(() => readdirSync(join(data, 'logs')).filter((name) => name.startsWith('core-')))
    .toEqual([`core-${day(13)}.jsonl`, `core-${day(0)}.jsonl`]);
  // A start looks at the trash too.
  await t.restart();
  await t.client.system.info({});
  expect(existsSync(join(artifact, 'content'))).toBe(true);
});
