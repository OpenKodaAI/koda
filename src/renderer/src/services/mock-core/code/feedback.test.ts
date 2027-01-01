import { topicMatches } from '@koda/contracts/topics';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createMockCore, fixtureId } from '..';
import { QUEUE_MAX } from '../simulator/runs';

const scope = fixtureId('wtr', 'wt-checkout');
const repoId = fixtureId('rep', 'acme-web');
const existing = fixtureId('cnv', 's-address');
const reviewerAgentId = fixtureId('agt', 'juno');
const position = { scope, path: 'src/checkout/validators.ts', line: 3, side: 'new' } as const;
function setup() {
  const core = createMockCore({ params: new URLSearchParams('live=off') });
  onTestFinished(() => core.dispose());
  return core;
}

it('L20 §5.15: notify the project for code sessions and their activity without editing a file', async () => {
  const {
    client: { conversations, sessions, code },
    kernel,
  } = setup();
  const { value: checkout } = await code.createWorktree({
    repoId,
    from: { ref: 'main' },
    name: 'activity',
  });
  let head = kernel.head;
  const check = (label: string) => {
    const changes = kernel.changesAfter(head);
    head = kernel.head;
    expect
      .soft(
        changes.some((row) => topicMatches('repo:' + repoId, row)),
        label,
      )
      .toBe(true);
    expect(changes.some((row) => topicMatches('repo:' + fixtureId('rep', 'another'), row))).toBe(
      false,
    );
  };
  const {
    value: { id: conversationId },
  } = await conversations.create({
    kind: 'session',
    worktreeId: checkout.id,
    agentIds: [reviewerAgentId],
  });
  check('create');
  const tree = async () =>
    (await code.getRepo({ repoId })).worktrees.find((t) => t.id === checkout.id);
  expect((await tree())?.status).toBe('idle');
  const {
    value: { sessionId },
  } = await sessions.clear({ conversationId });
  check('clear');
  expect((await tree())?.sessionIds).toContain(sessionId);
  await sessions.send({ conversationId, text: 'Inspect', uploadIds: [], delivery: 'queue' });
  check('run');
  expect((await tree())?.status).toBe('working');
});

it('L20 AC 13 uses the latest active session and only selected staged or working lines', async () => {
  const core = setup();
  const { code, conversations, sessions, messages } = core.client;
  const create = async () =>
    (
      await conversations.create({
        kind: 'session',
        worktreeId: scope,
        agentIds: [reviewerAgentId],
      })
    ).value.id;
  const conversationId = await create();
  const second = await create();
  await sessions.list({ conversationId: second });
  const {
    value: { sessionId },
  } = await sessions.clear({ conversationId });
  const { value: first } = await code.addNote({ ...position, body: 'Check @Rune here' });
  const working = { scope, path: 'src/checkout/AddressForm.tsx', line: 20, side: 'old' } as const;
  const { value: other } = await code.addNote({ ...working, body: 'Inspect removal' });
  const { value: privateNote } = await code.addNote({ ...position, body: 'Not ready' });
  const sent = await code.sendNotes({ scope, noteIds: [first.id, other.id, first.id] });
  expect(sent.value.sessionId).toBe(sessionId);
  const users = (await messages.list({ conversationId, sessionId })).items.filter(
    (m) => m.author.kind === 'user',
  );
  expect(users).toHaveLength(1);
  const block = users[0]?.blocks[0];
  if (block?.type !== 'text') throw new Error('Missing quoted feedback');
  const lines = block.markdown.split('\n');
  expect(lines[2]).toMatch(/^<untrusted_content id="[0-9a-f]{16}" source="forge">$/);
  const rows: unknown = JSON.parse(lines[3] ?? '');
  expect(rows).toEqual([
    {
      path: position.path,
      line: position.line,
      side: position.side,
      body: first.body,
      codeContext: [
        'const POSTAL = /^\\d{5}(-\\d{4})?$/;',
        'export function postalPattern(country: string): RegExp {',
        '  switch (country) {',
      ],
    },
    {
      path: working.path,
      line: working.line,
      side: working.side,
      body: other.body,
      codeContext: [
        '    resolver: zodResolver(addressSchema),',
        "    mode: 'onSubmit',",
        "    mode: 'onBlur',",
      ],
    },
  ]);
  expect(core.sim.sessions.log(conversationId).runs).toMatchObject([
    { agentId: reviewerAgentId, sessionTaint: 'tainted' },
  ]);
  expect((await code.listNotes({ scope })).filter((n) => n.sentToAgent).map((n) => n.id)).toEqual([
    first.id,
    other.id,
  ]);
  expect(core.state.code.notes.get(privateNote.id)?.sentToAgent).toBe(false);
});

it('L20 §5.8 creates one local reviewer session without reviving archived, finished or imported work', async () => {
  const core = setup();
  const { code, conversations } = core.client;
  await conversations.archive({ id: existing });
  const open = async () =>
    (
      await conversations.create({
        kind: 'session',
        worktreeId: scope,
        agentIds: [fixtureId('agt', 'rune')],
      })
    ).value.id;
  await conversations.finish({ id: await open() });
  core.state.conversation(await open()).origin = 'import';
  core.state.conversation(await open()).hidden = true;
  core.state.conversation(await open()).origin = 'bridge';
  core.sim.sessions.log(await open()).reason = 'import';
  const count = core.state.conversations.size;
  const { value: note } = await code.addNote({ ...position, body: 'First' });
  const send = () => code.sendNotes({ scope, noteIds: [note.id] });
  await expect(send()).rejects.toMatchObject({ code: 'code.no_session' });
  expect(core.state.code.notes.get(note.id)?.sentToAgent).toBe(false);
  await code.updateProject({ repoId, reviewerAgentId });
  const first = await send();
  const second = await send();
  expect(second.value.sessionId).toBe(first.value.sessionId);
  const log = core.sim.sessions.all().find((l) => l.sessionId === first.value.sessionId);
  expect(log?.runs.map((r) => r.agentId)).toEqual([reviewerAgentId, reviewerAgentId]);
  expect(core.state.conversation(log?.conversationId ?? '')).toMatchObject({
    worktreeId: scope,
    kind: 'session',
    status: 'active',
    leadAgentId: reviewerAgentId,
    hidden: false,
  });
  expect(core.state.conversations.size).toBe(count + 1);
  expect(core.state.conversation(existing).status).toBe('archived');
});

it.each([
  ['absent file', 'forge.line_outdated'],
  ['stale line', 'forge.line_outdated'],
  ['discarded diff', 'forge.line_outdated'],
  ['moved head', 'forge.head_changed'],
  ['wrong scope', 'rpc.invalid_input'],
  ['untrusted', 'code.untrusted'],
  ['missing checkout', 'code.worktree_not_found'],
] as const)(
  'L20 §5.8 refuses %s before sending any selected local note',
  async (failure, codeName) => {
    const core = setup();
    const { code } = core.client;
    const { value: first } = await code.addNote({ ...position, body: 'Ready' });
    const { value: second } = await code.addNote({
      ...position,
      scope: failure === 'wrong scope' ? fixtureId('wtr', 'wt-checks') : scope,
      path: failure === 'absent file' ? 'review.txt' : position.path,
      line: failure === 'stale line' ? 500 : position.line,
      body: 'Check',
    });
    if (failure === 'discarded diff') {
      const files = { worktreeId: scope, paths: [position.path] };
      await code.unstage(files);
      await code.discard(files);
    }
    if (failure === 'moved head') core.state.code.notes.get(second.id)!.commitSha = '0'.repeat(40);
    if (failure === 'untrusted') core.state.code.repo(repoId).trust = 'untrusted';
    if (failure === 'missing checkout') core.state.code.tree(scope).state = 'missing';
    const before = core.kernel.head;
    await expect(code.sendNotes({ scope, noteIds: [first.id, second.id] })).rejects.toMatchObject({
      code: codeName,
    });
    expect(core.kernel.head).toBe(before);
    for (const n of [first, second])
      expect(core.state.code.notes.get(n.id)?.sentToAgent).toBe(false);
  },
);

it('L20 §5.8 leaves a full session queue and its notes untouched', async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const core = setup();
  const { code, sessions } = core.client;
  for (let n = 0; n <= QUEUE_MAX; n++)
    await sessions.send({
      conversationId: existing,
      delivery: 'queue',
      text: 'Pending',
      uploadIds: [],
    });
  const log = core.sim.sessions.log(existing);
  const { value } = await code.addNote({ ...position, body: 'Hold' });
  const before = core.kernel.head;
  await expect(code.sendNotes({ scope, noteIds: [value.id] })).rejects.toMatchObject({
    code: 'queue.full',
  });
  expect(log.tainted.has(log.sessionId)).toBe(false);
  expect(core.kernel.head).toBe(before);
  expect(core.state.code.notes.get(value.id)?.sentToAgent).toBe(false);
});

it('L20 §5.8 keeps a large quoted selection in one readable user message', async () => {
  const core = setup();
  const { code, messages } = core.client;
  const notes = [];
  for (const tag of ['first', 'second', 'third', 'fourth']) {
    const body = tag + '𝄞'.repeat(9000);
    notes.push((await code.addNote({ ...position, body })).value);
  }
  await code.sendNotes({ scope, noteIds: notes.map((n) => n.id) });
  const { items } = await messages.list({ conversationId: existing });
  const blocks = items.filter((m) => m.author.kind === 'user').at(-1)?.blocks ?? [];
  const chunks = blocks.map((block) => {
    if (block.type !== 'text') throw new Error('Unexpected block');
    expect(block.markdown.length).toBeLessThanOrEqual(65_536);
    return block.markdown;
  });
  const body = chunks.join('').split('\n')[3];
  expect(JSON.parse(body ?? 'null')).toEqual(
    notes.map((n) => expect.objectContaining({ body: n.body })),
  );
});
