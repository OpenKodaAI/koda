import { AgentIdSchema } from '@koda/contracts/entities/agent';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, afterEach, it, expect } from 'vitest';
import { fakeHostBridge } from '../api/testing';
import { source, transferFixture, accept } from './testing/transfer-fixture';
import { LOCAL, PROVIDER } from './testing';
import { importedRoutines } from './import-routines';

let h: ReturnType<typeof transferFixture>;
beforeEach(() => {
  h = transferFixture(
    fakeHostBridge({
      'os.pickSave': ({ defaultName }) => ({ path: join(h.home, defaultName ?? 'out') }),
    }),
  );
});
afterEach(() => h.close());

function full() {
  const start = source();
  return {
    ...start,
    agent: {
      ...start.agent,
      credentials: 'unsafe',
      budget: 9999999999,
      brain: { ...start.agent.brain, fallbackAllowCrossing: true, knowledgeAutoInject: false },
      tools: [{ integrationId: 'git', access: 'write', requiresApproval: true }],
      permissions: {
        mode: 'full-access',
        audience: 'anyone',
        canSendMessages: true,
        canSpendMoney: true,
        canDeleteFiles: true,
        canPublish: true,
        externalKnowledge: true,
        externalMemory: 'pinned-and-recall',
        browserProfile: 'shared',
        externalRuntimeAcks: [{ runtime: 'unknown' }],
      },
      memory: [0, 1, 2].map((i) => ({
        kind: 'fact',
        title: 'Topic ' + i,
        content: 'New note ' + i,
        pinned: i < 2,
      })),
      routines: [
        {
          name: 'Weekly',
          instruction: 'Check the work queue every Monday.',
          trigger: { kind: 'schedule', cron: '0 10 * * 1', tz: 'UTC' },
          enabled: true,
        },
      ],
    },
  };
}
const files = {
  'skills/example/SKILL.md':
    '---\nname: example\ndescription: A careful test case.\n---\nReview the task.',
  'skills/example/scripts/info': 'Show a summary.',
};

it('applies permissions, review decisions, paused routines and taint in one write', async () => {
  const events: string[] = [];
  h.domainBus.on('agent.imported', ({ agentId }) => events.push(agentId));
  const raw = full();
  const shown = await h.stage(
    h.folder(
      {
        ...raw,
        agent: {
          ...raw.agent,
          knowledge: [
            { kind: 'folder', origin: 'local-folder', name: 'Private', location: '/private/path' },
            {
              kind: 'link',
              origin: 'url',
              name: 'Guide',
              location: 'https://example.invalid/guide',
            },
          ],
        },
      },
      { ...files, 'knowledge/faq.md': 'Answer.' },
    ),
  );
  expect(shown).toMatchObject({
    instructions: raw.agent.instructions,
    permissions: { mode: 'full-access', externalKnowledge: true },
    tools: raw.agent.tools,
    modelId: PROVIDER + ':writer',
    modelUnavailable: false,
    memory: raw.agent.memory,
    skills: [
      { name: 'example', files: [{ name: 'scripts/info', script: true, text: 'Show a summary.' }] },
    ],
  });
  expect(shown.knowledge.map((k) => k.location)).toEqual(['', 'https://example.invalid/guide', '']);
  const linked: string[] = [];
  h.knowledge.importLink = (_, id, url) => {
    linked.push(url);
    return id;
  };
  h.knowledge.importFile = (tx, id, blob, name) => {
    expect(tx.conn.inTransaction).toBe(true);
    expect(name).toBe('faq.md');
    expect(readFileSync(h.blobs.pathOf(blob), 'utf8')).toBe('Answer.');
    linked.push(name);
    return id;
  };
  const choice = { ...accept(shown.importId), acceptSkills: ['example'], acceptMemory: ['0'] };
  const { value: a } = await h.api.importCommit(choice, LOCAL);
  expect(linked).toEqual(['faq.md', 'https://example.invalid/guide']);
  expect(a).toMatchObject({
    instructions: raw.agent.instructions,
    fallbackAllowCrossing: false,
    permissions: {
      mode: 'ask',
      canSendMessages: false,
      canSpendMoney: false,
      canDeleteFiles: false,
      canPublish: false,
      audience: 'only-me',
      browserProfile: 'own',
      externalKnowledge: false,
      externalMemory: 'off',
      externalRuntimeAcks: [],
    },
    tools: [{ integrationId: 'git', access: 'off' }],
  });
  expect(events).toEqual([a.id]);
  const { conn } = h.db;
  expect(conn.prepare('select origin from agents where id=?').pluck().get(a.id)).toBe('imported');
  expect(conn.prepare('select perm_mac from agents where id=?').pluck().get(a.id)).toBe('unsigned');
  expect(
    conn
      .prepare('select author,version from agent_instruction_versions where agent_id=?')
      .get(a.id),
  ).toEqual({ author: 'import', version: 1 });
  expect(
    conn
      .prepare(
        'select pinned,tainted,status,source,reviewed_at is not null reviewed from memories where agent_id=? order by title',
      )
      .all(a.id),
  ).toEqual([
    { pinned: 0, tainted: 1, status: 'active', source: 'import', reviewed: 1 },
    { pinned: 0, tainted: 1, status: 'pending', source: 'import', reviewed: 0 },
    { pinned: 0, tainted: 1, status: 'pending', source: 'import', reviewed: 0 },
  ]);
  expect(h.skills.index(a.id).find((s) => s.name === 'example')?.scriptsTrusted).toBe(false);
  const row = conn
    .prepare("select manifest from agent_imports where state='committed'")
    .pluck()
    .get();
  expect(JSON.parse(String(row))).toMatchObject({
    agentId: a.id,
    routines: [{ enabled: false, pausedReason: 'import' }],
  });
  const again = await h.stage(h.folder(raw, files));
  const second = await h.api.importCommit(
    {
      ...choice,
      name: 'Second',
      importId: again.importId,
      pinMemory: ['0'],
      trustScripts: ['example'],
    },
    LOCAL,
  );
  expect(
    conn
      .prepare('select pinned from memories where agent_id=? order by title')
      .pluck()
      .all(second.value.id),
  ).toEqual([1, 0, 0]);
  expect(h.skills.index(second.value.id).find((s) => s.name === 'example')?.scriptsTrusted).toBe(
    true,
  );
});

it('rolls back the full import when a participant fails and allows one successful retry with the same review', async () => {
  const shown = await h.stage(h.folder(full(), { ...files, 'knowledge/faq.md': 'Question.' }));
  const choice = { ...accept(shown.importId), acceptSkills: ['example'], acceptMemory: ['0'] };
  h.knowledge.importFile = () => {
    throw new Error('participant failed');
  };
  await expect(h.api.importCommit(choice, LOCAL)).rejects.toThrow('participant failed');
  for (const table of ['agents', 'skills', 'memories', 'agent_instruction_versions'])
    expect(
      h.db.conn
        .prepare('select count(*) from ' + table)
        .pluck()
        .get(),
    ).toBe(0);
  expect((await h.api.importReviews({ limit: 1 }, LOCAL)).items[0]?.importId).toBe(shown.importId);
  h.knowledge.importFile = (_tx, _agent, blob) => blob;
  const commits = await Promise.allSettled([
    h.api.importCommit(choice, LOCAL),
    h.api.importCommit(choice, LOCAL),
  ]);
  expect(commits.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(h.db.conn.prepare('select count(*) from agents').pluck().get()).toBe(1);
  expect((await h.api.importReviews({ limit: 1 }, LOCAL)).items).toEqual([]);
});

it('L10 AC 20: exports portable agent data and imports identity, brain, instructions, skills and disabled routines', async () => {
  const original = await h.stage(h.folder(full(), files));
  const { value: agent } = await h.api.importCommit(
    { ...accept(original.importId, 'Writer'), acceptSkills: ['example'], acceptMemory: ['0'] },
    LOCAL,
  );
  const fileId = h.ids.next('kno');
  const { id: blob } = await h.blobs.put(Buffer.from('file with synthetic-marker'), {
    kind: 'knowledge_item',
    id: fileId,
  });
  h.db.write(({ conn }) => {
    const insert =
      conn.prepare(`insert into knowledge_items(id,agent_id,kind,origin,name,location,source_account_id,blob_id,added_at,updated_at)
     values(?,?,?,?,?,'/private/hidden','private-account',?,0,0)`);
    insert.run(fileId, agent.id, 'file', 'upload', 'guide.md', blob);
    insert.run(h.ids.next('kno'), agent.id, 'folder', 'local-folder', 'Notes', null);
    insert.run(h.ids.next('kno'), agent.id, 'repo', 'git', 'Repo', null);
  });
  const { path } = (
    await h.api.export(
      { id: AgentIdSchema.parse(agent.id), include: { memory: true, knowledgeFiles: true } },
      LOCAL,
    )
  ).value;
  expect(path).toBe(join(h.home, 'writer.koda-agent'));
  const bytes = readFileSync(join(path, 'agent.json'), 'utf8');
  expect(bytes).not.toMatch(
    /private-account|\/private\/hidden|budget|synthetic-marker|credential|prv_|agt_|outputDir/,
  );
  const document = JSON.parse(bytes) as { agent: { knowledge: object[]; memory: object[] } };
  expect(document.agent.knowledge).toHaveLength(3);
  for (const row of document.agent.knowledge) expect(row).not.toHaveProperty('location');
  expect(document.agent.memory).toHaveLength(1);
  expect(readFileSync(join(path, 'knowledge/guide.md'), 'utf8')).toBe('file with [redacted]');
  expect(readFileSync(join(path, 'skills/example/scripts/info'), 'utf8')).toBe('Show a summary.');
  const again = await h.stage(path);
  expect(again.name).toBe(agent.name);
  expect(again.routines).toEqual(original.routines);
  h.knowledge.importFile = (_tx, _owner, digest) => digest;
  const { value: copy } = await h.api.importCommit(
    { ...accept(again.importId, 'Other'), acceptSkills: ['example'] },
    LOCAL,
  );
  for (const key of [
    'role',
    'description',
    'mascot',
    'temperature',
    'effort',
    'modelId',
    'maxOutputTokens',
    'instructions',
    'knowledgeAutoInject',
  ] as const)
    expect(copy[key]).toEqual(agent[key]);
  expect(importedRoutines(h.db.conn, copy.id)).toEqual(importedRoutines(h.db.conn, agent.id));
  expect(h.skills.index(copy.id).find((s) => s.name === 'example')).toMatchObject({
    scriptsTrusted: false,
  });
  await expect(
    h.api.export(
      { id: AgentIdSchema.parse(agent.id), include: { memory: false, knowledgeFiles: false } },
      LOCAL,
    ),
  ).rejects.toMatchObject({ code: 'export.write_failed' });
  expect(existsSync(join(path, 'knowledge/guide.md'))).toBe(true);
});
