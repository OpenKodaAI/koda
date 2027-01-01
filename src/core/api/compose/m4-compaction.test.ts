import { expect, it } from 'vitest';
import { chatCompletionStream } from '../../../../test/fake-provider-http';
import { upload, POLL } from './m4-fixture';
import { o200kCount } from '../../context';
import { setup } from './testing-compaction';

it('L07 §5.5: manual compaction counts the authorized recent file and fixed prompt before fitting the tail', async () => {
  const { t, agent, send, compact, last } = await setup();
  await t.client.agents.update({
    id: agent.id,
    rev: agent.rev,
    patch: { instructions: 'Careful'.repeat(1500) },
  });
  const file = await upload(
    t.client,
    'notes.txt',
    Buffer.from('Recent attachment.' + ' sea'.repeat(6000)),
  );
  await send('first');
  await send('read this', [file.uploadId]);
  expect(last()).toContain('Recent attachment.');
  const result = await compact();
  expect(result?.strategy).toBe('summary');
  expect(result?.tokensAfter).toBeGreaterThan(9000);
  await send('continue');
  expect(last()).toContain('Recent attachment.');
  expect(o200kCount(last())).toBeLessThan(32000);
});

it('L07 AC 19: scheduled compaction projects attachments after the owning run completes', async () => {
  const { server, t, key, send } = await setup();
  await send('first');
  const file = await upload(
    t.client,
    'notes.txt',
    Buffer.from('Recent attachment.' + ' sea'.repeat(9000)),
  );
  const path = server.requests.find((r) => r.path.endsWith('/chat/completions'))!.path;
  let release!: () => void;
  const after = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.script('POST', path, { ...chatCompletionStream('fake-model:latest'), after });
  const pending = send('read this', [file.uploadId]);
  try {
    await expect
      .poll(() => server.requests.some((r) => r.body.includes('Recent attachment.')), POLL)
      .toBe(true);
    expect((await t.client.context.compact(key)).value.status).toBe('scheduled');
  } finally {
    release();
    await pending;
  }
  await expect
    .poll(async () => (await t.client.context.compactions(key)).items[0]?.status, POLL)
    .toBe('applied');
  const [job] = (await t.client.context.compactions(key)).items;
  expect(job?.tokensAfter).toBeGreaterThan(8000);
});

it('L07 §5.5: a smaller window checks estimated file and prefix costs even after a tiny provider report', async () => {
  const { t, send, smaller, key, last } = await setup();
  const file = await upload(
    t.client,
    'notes.txt',
    Buffer.from('Recent attachment.' + ' sea'.repeat(5000)),
  );
  await send('first' + ' land'.repeat(7500));
  await send('read this', [file.uploadId]);
  await expect(smaller(10000)).rejects.toMatchObject({ code: 'context.window_exceeded' });
  expect((await t.client.context.usage(key)).limitTokens).toBe(32000);
  await smaller(20000);
  expect((await t.client.context.compactions(key)).items[0]).toMatchObject({
    strategy: 'summary',
    trigger: 'window_change',
    status: 'applied',
  });
  await send('continue');
  expect(last().includes('Recent attachment.')).toBe(true);
  expect((await t.client.context.compactions(key)).items.map((c) => c.status)).toEqual([
    'applied',
    'failed',
  ]);
  expect(o200kCount(last())).toBeLessThan(20000);
});

it('L07 AC 16: truncation retains all whole turns that fit after restoring the first user message', async () => {
  const { t, send, compact } = await setup(false, 40000);
  const ids: string[] = [];
  for (let i = 0; i < 10; i++) ids.push(await send('turn ' + i + ' sea'.repeat(2700)));
  expect((await compact())?.strategy).toBe('truncate');
  const first = t.db
    .prepare("select json_extract(reinjected,'$.tail') from compactions where strategy='truncate'")
    .pluck()
    .get();
  const retained = ids.length - ids.indexOf(String(first));
  expect(retained).toBeGreaterThan(4);
  expect(retained).toBeLessThan(10);
  const bounds = t.db
    .prepare("select boundary_seq,tail_from_seq from compactions where strategy='truncate'")
    .get();
  expect(bounds).toEqual(
    t.db
      .prepare(
        "select max(last_seq) boundary_seq, (select first_seq from messages where id=?) tail_from_seq from messages where first_seq<(select first_seq from messages where id=?) and author_kind in ('user','agent')",
      )
      .get(first, first),
  );
  const total = t.db
    .prepare("select tokens_after from compactions where strategy='truncate'")
    .pluck()
    .get() as number;
  expect(total).toBeLessThanOrEqual(26000);
  expect(26000 - total).toBeLessThan(2750);
});

it('L07 §5.7: a pruned skill restores the sent instruction in section 11', async () => {
  const { t, agent, send, compact, last } = await setup();
  const marker = 'Count the kingfishers.';
  await t.client.skills.create({
    form: {
      name: 'chapter',
      scope: 'agent',
      agentId: agent.id,
      title: 'Chapter',
      description: 'Format a chapter.',
      instructions: marker + ' bird'.repeat(1500),
      files: [],
      tools: [],
    },
  });
  await send('/chapter first');
  for (let i = 0; i < 4; i++) await send('more ' + i + ' sea'.repeat(2800));
  expect((await compact())?.strategy).toBe('summary');
  await send('continue');
  const prompt = last();
  expect(prompt.indexOf('<conversation_summary ')).toBeGreaterThan(-1);
  expect(prompt.indexOf(marker)).toBeGreaterThan(prompt.indexOf('<conversation_summary '));
  expect(prompt.indexOf(marker)).toBeLessThan(prompt.indexOf('</conversation_summary>'));
  expect(prompt.lastIndexOf(marker)).toBe(prompt.indexOf(marker));
  expect(
    t.db.prepare("select count(*) from context_prunes where kind='tool_result'").pluck().get(),
  ).toBe(1);
});

it('L07 §5.3: idle usage preserves system, tools and pinned memory and reflects a switch before another send', async () => {
  const { t, agent, usage, send, compact, smaller } = await setup();
  await t.client.memory.create({
    scope: 'agent',
    agentId: agent.id,
    title: 'Ithaca',
    content: 'Sail home.',
    kind: 'fact',
    pinned: true,
  });
  await send('first' + ' sea'.repeat(6000));
  await send('then');
  expect((await compact())?.strategy).toBe('summary');
  const u = await usage();
  expect
    .soft(u.categories.map((c) => c.id))
    .toEqual(expect.arrayContaining(['system', 'tools', 'memory', 'messages']));
  expect(u.categories.reduce((sum, c) => sum + c.tokens, 0)).toBe(u.usedTokens);
  await smaller(16000);
  expect(t.db.prepare('select limit_tokens,buffer_tokens from context_snapshots').get()).toEqual({
    limit_tokens: 16000,
    buffer_tokens: 4000,
  });

  expect(await usage()).toMatchObject({
    limitTokens: 16000,
    bufferTokens: 4000,
    pendingCompaction: false,
  });
});
