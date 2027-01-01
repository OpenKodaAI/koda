import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { POLL, desktopFixture } from './m4-fixture';
import { createFeedback, pull } from './m6-pull-feedback-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
const feedback = (format?: 'sha1' | 'sha256') => createFeedback(desktop, format);

async function deliveryError(
  f: Awaited<ReturnType<typeof feedback>>,
  send: () => Promise<unknown>,
) {
  let settled = false;
  const outcome = send()
    .then(
      () => undefined,
      (error: unknown) => error,
    )
    .finally(() => {
      settled = true;
    });
  await expect
    .poll(() => {
      f.app.clock.advance(0);
      return settled;
    }, POLL)
    .toBe(true);
  return outcome;
}

it.each(['sha1', 'sha256'] as const)(
  'L20 AC 13: preserve the reviewed %s pull head from the project cache',
  async (format) => {
    const f = await feedback(format);
    const n = await f.note('local feedback');
    expect((await f.saved()).find((row) => row.id === n.id)?.commitSha).toBe(f.head);
    expect(n.commitSha).toBe(f.head);
    f.advance();
    await expect(f.send(n.id)).rejects.toMatchObject({ code: 'forge.head_changed' });
    expect(f.runs()).toEqual([]);
  },
);

it('L20 §2.4: never infer a note revision from an unrelated account or unscoped pull', async () => {
  const f = await feedback();
  const changed = f.app.db
    .prepare("update forge_objects set key=? where repo_id=? and kind='pull'")
    .run('unrelated:3', f.repoId);
  expect(changed.changes).toBe(1);
  expect((await f.note('no current pull')).commitSha).toBeUndefined();
  f.app.db
    .prepare("update forge_objects set key=? where repo_id=? and kind='pull'")
    .run('3', f.repoId);
  expect((await f.note('legacy pull')).commitSha).toBeUndefined();
});
it.each([
  ['note', 'head'],
  ['comment', 'head'],
  ['review', 'head'],
  ['note', 'source'],
  ['comment', 'target'],
  ['inline', 'head'],
  ['publish', 'target'],
  ['comment', 'base'],
  ['inline', 'start'],
] as const)(
  'L20 §5.8: stop %s delivery when the %s changes while reading files',
  async (kind, field) => {
    const f = await feedback();
    const n = await f.note('local feedback');
    f.during(field);
    const actions = {
      note: () => f.send(n.id),
      comment: f.remote,
      review: f.review,
      inline: f.inline,
      publish: () => f.publish(n.id),
    };
    const send = actions[kind];
    const outcome = await deliveryError(f, send);
    expect(f.runs()).toEqual([]);
    expect(outcome).toMatchObject({ code: 'forge.head_changed' });
    expect(f.messages()).toEqual([]);
    expect(f.writes).toEqual([]);
    expect(await f.saved()).toMatchObject([{ id: n.id, sentToAgent: false }]);
  },
);

it.each(['note', 'comment'])(
  'L20 AC 13: deliver one selected %s with three lines despite a title change',
  async (kind) => {
    const f = await feedback();
    const n = await f.note('local feedback');
    const other = await f.note('excluded feedback');
    const out = kind === 'note' ? await f.send(n.id) : await f.remote();
    const [run] = f.runs();
    if (typeof run !== 'string') throw new Error('No run');
    await f.app.waitForRun(run);
    expect(f.runs()).toEqual([run]);
    const messages = f.messages();
    expect(messages).toHaveLength(1);
    const message = String(messages[0]);
    expect(message).toContain(kind === 'note' ? 'local feedback' : 'remote feedback');
    expect(message).not.toContain('excluded feedback');
    expect(message).toContain('"codeContext":["a","new line","c"]');
    expect(
      f.app.db
        .prepare('select state from session_taint where session_id=?')
        .pluck()
        .get(out.value.sessionId),
    ).toBe('tainted');
    const all = await f.saved();
    expect(all.find((v) => v.id === n.id)?.sentToAgent).toBe(kind === 'note');
    expect(all.find((v) => v.id === other.id)?.sentToAgent).toBe(false);
  },
);

it.each([true, false])(
  'R4022: skip an archived author with reviewer available %s',
  async (available) => {
    const f = await feedback();
    const note = await f.note('select an eligible agent');
    const { db } = f.app;
    const reviewer = available ? (await f.app.chat('Reviewer')).agent.id : null;
    const tree = db
      .prepare('select worktree_id from koda_pulls where repo_id=?')
      .pluck()
      .get(f.repoId);
    db.prepare(
      "update agents set state='archived' where id=(select agent_id from koda_pulls where repo_id=?)",
    ).run(f.repoId);
    db.prepare('update repos set reviewer_agent_id=? where id=?').run(reviewer, f.repoId);
    const result = await deliveryError(f, () => f.send(note.id));
    const runs = db
      .prepare(
        'select r.id, r.agent_id, c.worktree_id from runs r join conversations c on c.id=r.conversation_id',
      )
      .all();
    if (available) {
      expect(result).toBeUndefined();
      expect(runs).toMatchObject([{ agent_id: reviewer, worktree_id: tree }]);
      expect(f.messages()).toEqual([expect.stringContaining('select an eligible agent')]);
      const id = db.prepare('select id from runs').pluck().get();
      if (typeof id !== 'string') throw new Error('Missing reviewer run');
      await f.app.waitForRun(id);
    } else {
      expect(result).toMatchObject({ code: 'code.no_session' });
      expect(runs).toEqual([]);
    }
    expect(await f.saved()).toMatchObject([{ id: note.id, sentToAgent: available }]);
  },
);

it('L20 §5.8: stop publication when the review target changes during an agent run', async () => {
  const f = await feedback();
  f.afterReview();
  const result = await deliveryError(f, f.review);
  expect(f.runs()).toHaveLength(1);
  expect(result).toMatchObject({ code: 'forge.head_changed' });
  expect(f.writes).toEqual([]);
});

it.each([false, true])(
  'L20 §5.8: check once between each GitLab review write (separate body %s)',
  async (withBody) => {
    const f = await feedback();
    const n = await f.note('sent');
    const sequence = await f.approve(n.id, withBody ? 'Review' : undefined);
    expect(sequence).toEqual([
      '/discussions',
      'check',
      ...(withBody ? ['/notes', 'check'] : []),
      '/approve',
      'check',
    ]);
  },
);

it('L20 §5.8: retain a confirmed note when the target changes before the review body', async () => {
  const f = await feedback();
  const n = await f.note('sent');
  f.afterInline();
  await expect(f.publish(n.id)).rejects.toMatchObject({ code: 'forge.head_changed' });
  expect(f.writes).toEqual([pull + '/discussions']);
  expect(await f.saved()).toMatchObject([{ id: n.id, sentToAgent: true }]);
});
