import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import { getHeapStatistics } from 'node:v8';
import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, type Desktop } from './m4-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
const stress = process.env['KODA_HISTORY_STRESS'] === '1';
const count = stress ? 5600 : 60;
const text = 'Mineral observations. '.repeat(2600);
const large = Buffer.byteLength(text) * count;

async function sample(t: Desktop) {
  const { agent, conversationId } = await t.chat('Archived');
  const db = t.db;
  const session = 'ses_01JF0000000000000000000000';
  db.prepare(
    `insert into sessions(id,conversation_id,opened_reason,seed,status,created_at,closed_at) values(?,?,'new','empty','closed',1,2)`,
  ).run(session, conversationId);
  const insert =
    db.prepare(`insert into messages(id,session_id,conversation_id,ord,author_kind,blocks,status,first_seq,last_seq,created_at,updated_at)
  values(?,?,?,?,'user',?,'complete',?,?,1,1)`);
  db.transaction(() => {
    for (let i = 1; i <= count; i++) {
      const id = 'msg_' + String(i).padStart(26, '0');
      const blocks = JSON.stringify([{ type: 'text', markdown: i + ' ' + text }]);
      insert.run(id, session, conversationId, i, blocks, i, i);
    }
  })();
  const path = join(t.home, 'history.zip');
  t.dialogs.save = path;
  t.dialogs.confirmed = true;
  const job = await t.client.storage.export({
    destination: { pick: true },
    includeWorkspaceFiles: false,
  });
  await t.waitForJob(job.value.jobId);
  return { agentId: agent.id, path };
}

function written(dir: string) {
  if (!existsSync(dir)) return 0;
  for (const id of readdirSync(dir)) {
    const file = join(dir, id, 'conversations', '0.json');
    const size = statSync(file, { throwIfNoEntry: false })?.size;
    if (size && size < large) return size;
  }
  return 0;
}

async function monitor(t: Desktop, dir: string, jobId: string, read: () => Promise<string>) {
  const status = t.db.prepare('select status from jobs where id=?').pluck();
  await tick();
  let overlap = 0,
    sampled = 0,
    next = 1;
  while (status.get(jobId) === 'leased') {
    const size = written(dir);
    if (size >= next) {
      // Sample across the entire file without exhausting a client's burst at one fake instant.
      next = size + Math.ceil(large / 128);
      expect(t.db.inTransaction).toBe(false);
      expect(await read()).toBe('Existing');
      overlap++;
      sampled = Math.max(sampled, getHeapStatistics().used_heap_size);
    }
    await tick();
  }
  return { overlap, sampled };
}

it(
  'L10 §5.9 streams a large conversation while another client reads and commits all messages together',
  { timeout: 120_000 },
  async ({ annotate }) => {
    const { heap_size_limit: limit } = getHeapStatistics();
    if (stress) expect(large).toBeGreaterThan(limit);
    const original = await desktop();
    const { agentId, path } = await sample(original);
    const t = await desktop(original.clock.now() + 3_600_000);
    const { agent } = await t.chat('Existing');
    const { client } = t;
    const {
      value: { archiveId },
    } = await client.storage.inspectImport({ archive: await t.grant(path) });
    const {
      value: { jobId },
    } = await client.storage.importAgents({
      archiveId,
      agentIds: [agentId],
      include: { conversations: true },
    });
    const root = join(dirname(t.db.name), 'tmp', 'imports');
    const [, { overlap, sampled }] = await Promise.all([
      t.waitForJob(jobId),
      monitor(t, root, jobId, async () => (await t.other.agents.get({ id: agent.id })).name),
    ]);
    expect(overlap).toBeGreaterThan(0);
    const { items } = await client.agents.importReviews({ jobId });
    const review = items[0]!;
    expect(review.conversationBytes).toBeGreaterThan(large);
    expect(t.db.prepare('select count(*) from messages').pluck().get()).toBe(0);
    const started = performance.now();
    await client.agents.importCommit({
      importId: review.importId,
      name: 'Imported',
      acceptSkills: [],
      trustScripts: [],
      acceptMemory: 'none',
      pinMemory: [],
    });
    expect(
      t.db.prepare('select count(*) from messages where copied_from_id is not null').pluck().get(),
    ).toBe(count);
    await annotate(
      JSON.stringify({
        messages: count,
        bodyBytes: large,
        overlap,
        limit,
        sampled,
        after: getHeapStatistics().used_heap_size,
        commitMs: Math.round(performance.now() - started),
      }),
    );
    expect(readdirSync(root)).toEqual([]);
  },
);
