import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Task } from '@koda/contracts/entities/tasks';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { boardFixture, USER, type BoardFixture } from './testing';

let t: MigratedTestDb;
let b: BoardFixture;
let task: Task;
beforeEach(async () => {
  t = migratedTestDb();
  b = boardFixture(t);
  task = (await b.tasks.create({ title: 'a' }, USER)).value;
});
afterEach(() => t.close());

const code = (error: string) => expect.objectContaining({ code: error });
const attempt = async (fn: () => unknown) => fn();
const id = () => ({ id: task.id });

it('adds, renames, checks, orders and removes subtasks up to 100', async () => {
  for (const title of ['one', 'two', 'three']) await b.tasks.addSubtask({ ...id(), title }, USER);
  const [one, two, three] = (await b.tasks.get(id(), USER)).subtasks;
  if (!one || !two || !three) throw new Error('missing');
  await b.tasks.renameSubtask({ ...id(), subtaskId: one.id, title: 'uno' }, USER);
  await b.tasks.toggleSubtask({ ...id(), subtaskId: two.id }, USER);
  await b.tasks.reorderSubtask({ ...id(), subtaskId: three.id, beforeId: one.id }, USER);
  const { value } = await b.tasks.reorderSubtask(
    { ...id(), subtaskId: one.id, beforeId: null },
    USER,
  );
  expect(value.subtasks.map(({ title, done }) => [title, done])).toEqual([
    ['three', false],
    ['two', true],
    ['uno', false],
  ]);
  await b.tasks.removeSubtask({ ...id(), subtaskId: two.id }, USER);
  await expect(
    attempt(() => b.tasks.toggleSubtask({ ...id(), subtaskId: two.id }, USER)),
  ).rejects.toEqual(code('rpc.not_found'));
  for (let i = 2; i < 100; i += 1) await b.tasks.addSubtask({ ...id(), title: 'x' }, USER);
  await expect(attempt(() => b.tasks.addSubtask({ ...id(), title: 'x' }, USER))).rejects.toEqual(
    code('tasks.subtask_limit'),
  );
});

it('L17 §7: a link is a web address or a route of the app', async () => {
  const add = (href: string) =>
    attempt(() => b.tasks.addLink({ ...id(), kind: 'url', label: 'x', href }, USER));
  for (const href of [
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    ' javascript:alert(1)',
    'java\nscript:alert(1)',
    'data:text/html,x',
    'file:///etc/passwd',
    'koda://x',
    '//evil.example',
    '/\\evil.example',
    'https:evil',
    'chat/x',
  ])
    await expect(add(href), href).rejects.toEqual(code('tasks.bad_link'));
  await add('https://example.com/a?b=1#c');
  await add('http://localhost:3000');
  await add('/code/rep_1/pulls/4');
  await add('/code/rep_1/pulls/4');
  const { links } = await b.tasks.get(id(), USER);
  expect(links.map((link) => link.href)).toEqual([
    'https://example.com/a?b=1#c',
    'http://localhost:3000',
    '/code/rep_1/pulls/4',
  ]);
  const first = links[0];
  if (!first) throw new Error('missing');
  const { value } = await b.tasks.removeLink({ ...id(), linkId: first.id }, USER);
  expect(value.links).toHaveLength(2);
  await expect(
    attempt(() => b.tasks.removeLink({ ...id(), linkId: first.id }, USER)),
  ).rejects.toEqual(code('rpc.not_found'));
  for (let i = 2; i < 50; i += 1) await add(`https://example.com/${i.toString()}`);
  await expect(add('https://example.com/more')).rejects.toEqual(code('tasks.link_limit'));
});

it('answers a suggestion once and tells the run module about an accepted one', async () => {
  const accepted: unknown[] = [];
  b.board.attachRuns({
    changed: () => false,
    commented: () => undefined,
    linkAccepted: (link) => void accepted.push(link),
  });
  const repoId = t.ids.next('rep');
  const suggest = (ref: string) => {
    const suggestionId = t.ids.ulid();
    t.db.write((tx) =>
      tx.conn
        .prepare(
          `insert into task_link_suggestions (id, task_id, repo_id, kind, ref, found_in, created_at)
           values (?, ?, ?, 'branch', ?, 'branch', 0)`,
        )
        .run(suggestionId, task.id, repoId, ref),
    );
    return { ...id(), suggestionId };
  };
  const [yes, no] = [suggest('koda-1-a'), suggest('koda-1-b')];
  expect((await b.tasks.get(id(), USER)).linkSuggestions).toHaveLength(2);
  await b.tasks.acceptLinkSuggestion(yes, USER);
  const { value } = await b.tasks.dismissLinkSuggestion(no, USER);
  expect(value.linkSuggestions).toBeUndefined();
  expect(accepted).toEqual([{ taskId: task.id, repoId, kind: 'branch', ref: 'koda-1-a' }]);
  await expect(attempt(() => b.tasks.acceptLinkSuggestion(no, USER))).rejects.toEqual(
    code('tasks.suggestion_not_found'),
  );
});

it('L17 §5.11: a comment names agents only when a person wrote it', async () => {
  const [ana, anaMaria] = [b.agent('Ana'), b.agent('Ana Maria')];
  const { value } = await b.tasks.comment(
    { ...id(), text: 'Ask @ana maria, @Ana and me@ana.dev or @Anabel. @ANA again' },
    USER,
  );
  expect(value).toMatchObject({ code: '::comment', actor: { kind: 'user' } });
  expect(b.stored().at(-1)?.payload).toEqual({
    taskId: task.id,
    eventId: value.id,
    mentions: [anaMaria, ana],
    actor: { kind: 'user' },
  });
  expect(b.row(task.id)).toMatchObject({ version: 1 });
  const say = (text: string) => attempt(() => b.tasks.comment({ ...id(), text }, USER));
  await say('x'.repeat(10_000));
  await expect(say('x'.repeat(10_001))).rejects.toEqual(code('tasks.comment_too_long'));
  await expect(say(' \n ')).rejects.toEqual(code('rpc.invalid_input'));
});

it('reopening with a comment needs an agent and the run module, and moves the task once', async () => {
  await b.tasks.update({ ...id(), patch: { stateId: 'done' } }, USER);
  const reopen = () =>
    attempt(() => b.tasks.comment({ ...id(), text: 'again', reopenAndStart: true }, USER));
  await expect(reopen()).rejects.toEqual(code('tasks.no_assignee'));
  await b.tasks.update({ ...id(), patch: { assigneeAgentId: b.agent('Nova') } }, USER);
  await expect(reopen()).rejects.toEqual(code('rpc.not_found'));
  const seen: unknown[] = [];
  b.board.attachRuns({
    changed({ move }) {
      seen.push(move?.cause);
      return false;
    },
    commented: ({ reopened }) => void seen.push(reopened),
    linkAccepted: () => undefined,
  });
  await reopen();
  expect(seen).toEqual(['reopen', true]);
  expect(b.row(task.id)).toMatchObject({ state_id: 'planned', closed_at: null });
});

it('pages the history newest first', async () => {
  for (let i = 0; i < 7; i += 1) {
    t.clock.advance(1);
    await b.tasks.comment({ ...id(), text: i.toString() }, USER);
  }
  const texts: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await b.tasks.events({ taskId: task.id, limit: 3, cursor }, USER);
    texts.push(...page.items.map((event) => event.text));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  expect(texts).toEqual(['6', '5', '4', '3', '2', '1', '0', '']);
  await expect(
    attempt(() => b.tasks.events({ taskId: task.id, cursor: 'x' }, USER)),
  ).rejects.toEqual(code('rpc.invalid_input'));
});
