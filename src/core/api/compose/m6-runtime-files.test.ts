import {
  closeSync,
  existsSync,
  openSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { fixtureGit } from '../../../../test/fixtures/git';
import { projectFixture } from '../../db/testing';
import {
  configureWatch,
  fileDesktop,
  replaceWorkingRoot,
  rootMoves,
  skillForm,
} from './m6-runtime-files-fixture';

const signal = new AbortController().signal;
async function desktop() {
  const f = await fileDesktop(() => startFakeProviderServer([...defaultRoutes]));
  const skill = (
    await f.t.client.skills.create({ form: { ...skillForm, scope: 'agent', agentId: f.agentId } })
  ).value;
  return { ...f, skill };
}

it('L12 AC 9, 10, 16, 17: shares a linked checkout until the last process exits and taints its live readers before reuse', async () => {
  const f = await desktop();
  const { root, mainRoot } = f.link(projectFixture(f.k));
  const git = await fixtureGit(mainRoot);
  await git('init', '-q');
  await git(
    '-c',
    'user.name=Tester',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--allow-empty',
    '-qm',
    'Start',
  );
  await git('worktree', 'add', '-q', '--detach', root);
  const a = await f.turn(),
    b = await f.turn(await f.extra(), 'copilot');
  const x = a.start(),
    y = b.start();
  expect(x.outputDir).toBe(f.outputDir);
  await x.beforeTurn(a.runId, signal);
  await x.afterTurn(a.runId);
  await y.beforeTurn(b.runId, signal);
  const spec = join(root, '.agents', 'skills', 'koda-map-points', 'SKILL.md');
  const original = readFileSync(spec, 'utf8');
  expect(original).toContain(skillForm.instructions);
  expect(readFileSync(join(mainRoot, '.git', 'info', 'exclude'), 'utf8')).toContain(
    '.agents/skills/koda-*',
  );
  const refs = () =>
    f.t.db
      .prepare('select ref_count from skill_materializations where skill_id=?')
      .pluck()
      .get(f.skill.id);
  expect(refs()).toBe(2);
  writeFileSync(spec, original + 'Edited from outside.');
  await y.afterTurn(b.runId);
  expect(f.taint.state(a.sessionId)).toBe('tainted');
  expect(f.taint.state(b.sessionId)).toBe('tainted');
  expect(readFileSync(spec, 'utf8')).toBe(original);
  expect(
    f.t.db.prepare('select length(proof) from skill_external_edits').pluck().get(),
  ).toBeGreaterThan(0);
  await Promise.all([x.release(), x.release()]);
  expect(refs()).toBe(1);
  expect(existsSync(spec)).toBe(true);
  await y.release();
  expect(existsSync(spec)).toBe(false);
  expect(refs()).toBeUndefined();
  expect(await git('-C', root, 'status', '--porcelain')).toBe('');
});
it('L12 AC 21: external instruction audiences materialize only agent skills under their own conversation', async () => {
  const f = await desktop();
  await f.t.client.skills.create({ form: { ...skillForm, name: 'owner-only', scope: 'global' } });
  const a = await f.turn(f.conversationId, 'claude-cli', true);
  const lease = a.start();
  await lease.beforeTurn(a.runId, signal);
  expect(lease.cwd).toBe(join(f.outputDir, 'external', f.conversationId));
  expect(readdirSync(join(a.cwd, '.claude', 'skills'))).toEqual(['koda-map-points']);
  expect(existsSync(join(f.outputDir, '.claude'))).toBe(false);
  await lease.release();
});

it.each(rootMoves)(
  'L05 §3.1: denies a stale process, a foreign run and a replaced physical working root (%s)',
  async (mode) => {
    const f = await desktop();
    const a = await f.turn(),
      b = await f.turn(await f.extra());
    configureWatch(a.opts.workspace, mode);
    const first = a.start();
    expect(first.valid()).toBe(true);
    expect(() => a.start()).toThrow();
    await expect(first.beforeTurn(b.runId, signal)).rejects.toMatchObject({
      code: 'guardrail.denied',
    });
    await first.afterTurn(b.runId);
    await first.release();
    const next = a.start();
    await first.release();
    expect(next.valid()).toBe(true);
    await next.beforeTurn(a.runId, signal);
    await next.afterTurn(a.runId);
    expect(next.valid()).toBe(true);
    const readSkill = (root: string) =>
      readFileSync(join(root, '.agents', 'skills', 'koda-map-points', 'SKILL.md'));
    const original = readSkill(a.cwd);
    const { previous, replacement } = replaceWorkingRoot(a.cwd, mode);
    expect(next.valid()).toBe(false);
    await next.release();
    expect(readdirSync(replacement)).toEqual([]);
    expect(readSkill(previous)).toEqual(original);
  },
);
it('L12 §6: leaves a human skill untouched and appends one localized warning without the path', async () => {
  const f = await desktop();
  const a = await f.turn();
  const dir = join(a.cwd, '.agents', 'skills', 'koda-map-points');
  mkdirSync(dir, { recursive: true });
  const spec = join(dir, 'SKILL.md');
  writeFileSync(spec, 'User instructions');
  const lease = a.start();
  await lease.beforeTurn(a.runId, signal);
  await lease.afterTurn(a.runId);
  await lease.release();
  expect(readFileSync(spec, 'utf8')).toBe('User instructions');
  const notices = f.t.db
    .prepare(
      "select notice from messages where session_id=? and json_extract(notice,'$.key')='skills.materialize_failed'",
    )
    .all(a.sessionId);
  expect(notices).toHaveLength(1);
  expect(JSON.stringify(notices)).not.toContain(dir);
});
it('L09 AC 52: a watched edit is preserved and taints a live session between turns', async () => {
  const f = await desktop();
  const a = await f.turn();
  const watch = vi.spyOn(a.opts.workspace, 'watch');
  const lease = a.start();
  await lease.beforeTurn(a.runId, signal);
  await lease.afterTurn(a.runId);
  const spec = join(a.cwd, '.agents', 'skills', 'koda-map-points', 'SKILL.md');
  const text = readFileSync(spec, 'utf8');
  expect(watch).toHaveBeenCalled();
  writeFileSync(spec, text + 'Adjusted.');
  await expect
    .poll(() => {
      f.t.clock.advance(1000);
      return f.taint.state(a.sessionId);
    })
    .toBe('tainted');
  await expect.poll(() => (existsSync(spec) ? readFileSync(spec, 'utf8') : undefined)).toBe(text);
});

it('L12 AC 16: recovery waits for unlock before retiring a verified stale checkout', async () => {
  const f = await desktop();
  const a = await f.turn();
  const lease = a.start();
  await lease.beforeTurn(a.runId, signal);
  await lease.afterTurn(a.runId);
  const spec = join(a.cwd, '.agents', 'skills', 'koda-map-points', 'SKILL.md');
  a.complete();
  f.t.db.prepare("update runtime_sessions set state='lost' where session_id=?").run(a.sessionId);
  expect(lease.valid()).toBe(false);
  await lease.release();
  expect(existsSync(spec)).toBe(true);
  await f.t.restart('restore', { locked: true });
  expect(existsSync(spec)).toBe(true);
  await f.t.unlock();
  await f.current().runtimeFiles.recovered();
  expect(existsSync(spec)).toBe(false);
  expect(readdirSync(join(a.cwd, '.koda', 'skill-edits', '.agents'))).toEqual([]);
  expect(f.t.db.prepare('select count(*) from skill_materializations').pluck().get()).toBe(0);
});
it('L09 §5.9: a revoked worktree or unsigned agent change cannot redirect a live process', async () => {
  const f = await desktop();
  f.link(projectFixture(f.k));
  const a = await f.turn();
  const lease = a.start();
  await lease.beforeTurn(a.runId, signal);
  await lease.afterTurn(a.runId);
  f.revoke();
  expect(lease.valid()).toBe(false);
  await lease.release();
  const b = await f.turn(await f.extra());
  const other = b.start();
  f.t.db.prepare('update agents set output_dir=? where id=?').run(f.t.home, f.agentId);
  expect(other.valid()).toBe(false);
  await expect(other.beforeTurn(b.runId, signal)).rejects.toMatchObject({
    code: 'guardrail.denied',
  });
  expect(existsSync(join(f.t.home, '.agents'))).toBe(false);
});

it.each(['completed', 'cancelled with an open writer'])(
  'L12 AC 11, L09 §5.10: instruction review gates adoption of a preserved CLI edit (%s)',
  async (state) => {
    const f = await desktop();
    const a = await f.turn();
    const lease = a.start();
    const action = new AbortController();
    await lease.beforeTurn(a.runId, action.signal);
    const root = join(a.cwd, '.agents', 'skills');
    const spec = join(root, 'koda-map-points', 'SKILL.md');
    if (state === 'completed') {
      writeFileSync(spec, readFileSync(spec, 'utf8') + 'Use blue labels.');
      await lease.afterTurn(a.runId);
    } else {
      const writer = openSync(spec, 'a');
      try {
        writeSync(writer, 'Use blue labels.');
        action.abort();
        await lease.afterTurn(a.runId);
      } finally {
        closeSync(writer);
      }
      await lease.release();
    }
    const { items } = await f.t.client.approvals.list({ state: 'pending' });
    const reviews = items.filter((item) => item.kind === 'instructions.write');
    expect(reviews).toHaveLength(1);
    const [review] = reviews;
    if (!review) throw new Error('Missing instruction review');
    expect(review.blocking).toBe(false);
    const accept = () =>
      f.t.client.skills.resolveExternalEdit({ skillId: f.skill.id, root, accept: true });
    await expect(accept()).rejects.toMatchObject({ code: 'path.grant_invalid' });
    await f.t.client.approvals.answer({ approvalId: review.id, answer: 'allow-once' });
    const result = await accept();
    expect(result.value).toMatchObject({
      version: 2,
      instructions: expect.stringContaining('Use blue labels.'),
      scriptsTrusted: false,
    });
    expect(
      f.t.db
        .prepare('select author,tainted from skill_versions where skill_id=? and version=2')
        .get(f.skill.id),
    ).toMatchObject({ author: 'external', tainted: 1 });
    await lease.release();
  },
);
