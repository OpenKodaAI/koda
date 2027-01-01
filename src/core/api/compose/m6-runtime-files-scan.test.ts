import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { projectFixture } from '../../db/testing';
import {
  configureWatch,
  fileDesktop,
  replaceWorkingRoot,
  rootMoves,
} from './m6-runtime-files-fixture';

async function setup() {
  const f = await fileDesktop(() => startFakeProviderServer([...defaultRoutes]));
  const lookup = f.t.db.prepare('select origin_id,run_id from artifacts where path=?');
  return { ...f, artifact: (path: string) => lookup.get(path) };
}
const signal = new AbortController().signal;

it('L14 AC 34, L09 §5.10: cancellation still registers tainted CLI files and quarantines instruction writes once', async () => {
  const f = await setup();
  const a = await f.turn();
  const lease = a.start();
  const prior = join(a.cwd, 'prior.md');
  writeFileSync(prior, 'pre-existing');
  f.k.db.write((tx) => f.taint.raise(a.sessionId, 'tainted', 'shell', tx));
  const action = new AbortController();
  await lease.beforeTurn(a.runId, action.signal);
  const notes = join(a.cwd, 'notes.md'),
    instruction = join(a.cwd, 'AGENTS.md');
  writeFileSync(notes, 'notes from the CLI');
  writeFileSync(instruction, 'instruction pending review');
  const ci = join(a.cwd, '.github', 'workflows');
  mkdirSync(ci, { recursive: true });
  writeFileSync(join(ci, 'build.yml'), 'fixture');
  const review = (path: string) => f.d.m3.procs.files.review(path, statSync(path));
  expect(review(notes)).toBe('deny');
  await f.d.content.artifacts.scan(f.agentId);
  expect(f.artifact(notes)).toBeUndefined();
  action.abort();
  await Promise.all([lease.afterTurn(a.runId), lease.release()]);
  expect(review(notes)).toBe('allow');
  expect(review(instruction)).toBe('deny');
  expect(
    f.t.db
      .prepare(
        "select count(*) from approvals where kind='instructions.write' and run_id=? and blocking=0",
      )
      .pluck()
      .get(a.runId),
  ).toBe(1);
  expect(f.artifact(notes)).toMatchObject({ origin_id: f.conversationId, run_id: a.runId });
  expect(f.artifact(prior)).toMatchObject({ origin_id: null, run_id: null });
  expect(f.artifact(instruction)).toBeUndefined();
  expect(
    f.t.db.prepare('select run_id,session_id from tainted_files where path=?').get(notes),
  ).toMatchObject({ run_id: a.runId, session_id: a.sessionId });
  expect(
    f.t.db.prepare('select count(*) from sandbox_commands where scan_complete=0').pluck().get(),
  ).toBe(0);
});
it('L14 §5.6: worktree edits stay out of the artifact catalog while the effective output remains tracked', async () => {
  const f = await setup();
  const target = f.link(projectFixture(f.k));
  const a = await f.turn();
  const lease = a.start();
  await lease.beforeTurn(a.runId, signal);
  const path = join(target.root, 'code.md'),
    output = join(f.outputDir, 'report.md');
  writeFileSync(path, 'coding only');
  writeFileSync(output, 'tracked result');
  await lease.afterTurn(a.runId);
  expect(f.artifact(path)).toBeUndefined();
  expect(f.artifact(output)).toMatchObject({ origin_id: f.conversationId, run_id: a.runId });
});
it('L05 AC 39, L14 AC 28: an external scan stays inside the sender’s conversation', async () => {
  const f = await setup();
  const a = await f.turn(f.conversationId, 'acp', true);
  const lease = a.start();
  await lease.beforeTurn(a.runId, signal);
  const mine = join(a.cwd, 'own.md'),
    other = join(f.outputDir, 'outside.md');
  writeFileSync(mine, 'visible');
  writeFileSync(other, 'never claimed');
  await lease.release();
  expect(f.artifact(mine)).toMatchObject({ origin_id: f.conversationId, run_id: a.runId });
  expect(f.artifact(other)).toBeUndefined();
});
it('L14 §5.6: overlapping inventories on one output retain each observed file’s own run', async () => {
  const f = await setup();
  const a = await f.turn(),
    b = await f.turn(await f.extra());
  const first = a.start(),
    second = b.start();
  const one = join(a.cwd, 'first.md'),
    two = join(a.cwd, 'second.md');
  await first.beforeTurn(a.runId, signal);
  writeFileSync(one, 'first result');
  await second.beforeTurn(b.runId, signal);
  await first.afterTurn(a.runId);
  writeFileSync(two, 'second result');
  await second.afterTurn(b.runId);
  expect(f.artifact(one)).toMatchObject({ run_id: a.runId });
  expect(f.artifact(two)).toMatchObject({ run_id: b.runId });
});
it.each(rootMoves)(
  'L09 §5.10: a replacement at the same path leaves the original journal pending (%s)',
  async (mode) => {
    const f = await setup();
    const a = await f.turn();
    configureWatch(a.opts.workspace, mode);
    const lease = a.start();
    await lease.beforeTurn(a.runId, signal);
    expect(lease.valid()).toBe(true);
    replaceWorkingRoot(a.cwd, mode);
    const file = join(a.cwd, 'new-root.md');
    writeFileSync(file, 'another directory');
    expect(lease.valid()).toBe(false);
    await expect(lease.afterTurn(a.runId)).rejects.toMatchObject({ code: 'guardrail.scope_race' });
    await lease.release();
    expect(readFileSync(file, 'utf8')).toBe('another directory');
    expect(f.artifact(file)).toBeUndefined();
    expect(
      f.t.db
        .prepare('select count(*) from sandbox_commands where scan_complete=0 and run_id=?')
        .pluck()
        .get(a.runId),
    ).toBe(1);
  },
);
it('L14 AC 28: an owner turn copying a file into another conversation’s folder does not confer origin', async () => {
  const f = await setup();
  const a = await f.turn();
  const other = await f.extra();
  const folder = join(a.cwd, 'external', other);
  mkdirSync(folder, { recursive: true });
  const lease = a.start();
  await lease.beforeTurn(a.runId, signal);
  const file = join(folder, 'placed.md');
  writeFileSync(file, 'placed by owner');
  await lease.afterTurn(a.runId);
  expect(f.artifact(file)).toMatchObject({ origin_id: null, run_id: null });
});
it('L14 AC 34: identical observations in two overlapping inventories cannot prove the author', async () => {
  const f = await setup();
  const a = await f.turn();
  const b = await f.turn(await f.extra());
  const first = a.start(),
    second = b.start();
  await first.beforeTurn(a.runId, signal);
  await second.beforeTurn(b.runId, signal);
  const file = join(a.cwd, 'shared.md');
  writeFileSync(file, 'could be either run');
  await second.afterTurn(b.runId);
  await first.afterTurn(a.runId);
  expect(f.artifact(file)).toMatchObject({ origin_id: null, run_id: null });
});
