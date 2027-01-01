import { UsageBreakdownRowSchema } from '@koda/contracts/entities/reports';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { createNameSource } from './m8-names';
import { createSessionFacts, createStepFacts } from './m8-session-facts';

const tid = (prefix: string, n: number) => `${prefix}_${String(n).padStart(26, '0')}`;
const AGENT = tid('agt', 1);
const OLD_AGENT = tid('agt', 2);
const LOCAL = tid('prv', 1);
const SECOND = 1_000;

let db: MigratedTestDb;
beforeEach(() => {
  db = migratedTestDb();
  run(
    `insert into agents (id, name, name_key, role, mascot_seed, mascot_shape, mascot_hue, output_dir,
       sort_key, created_at, updated_at)
     values (?, 'Ada', 'ada', 'Writer', 's', 'bean', 'fog', '/out', 1, 0, 0)`,
    AGENT,
  );
});
afterEach(() => db.close());

const run = (sql: string, ...values: unknown[]) => db.db.conn.prepare(sql).run(...values);

function session(n: number, lead: string | null = AGENT) {
  run(
    `insert into conversations (id, kind, title, lead_agent_id, created_at, updated_at)
     values (?, 'session', ?, ?, 0, 0)`,
    tid('cnv', n),
    `Talk ${n}`,
    lead,
  );
  run(
    `insert into sessions (id, conversation_id, opened_reason, seed, created_at)
     values (?, ?, 'new', 'empty', ?)`,
    tid('ses', n),
    tid('cnv', n),
    n,
  );
  return tid('ses', n);
}

let ord = 0;
function runOf(n: number, status: string, started: number | null, ended: number | null) {
  ord += 1;
  const id = tid('run', ord);
  run(
    `insert into runs (id, session_id, conversation_id, agent_id, status, trigger,
       initiating_principal, queue_ord, runtime, model_id, provider_connection_id, effort,
       permission_mode, root_run_id, queued_at, started_at, ended_at, updated_at)
     values (?, ?, ?, ?, ?, 'user', 'local-desktop', ?, 'native', 'prv_1:m', 'prv_1', 'medium',
       'ask', ?, ?, ?, ?, 0)`,
    id,
    tid('ses', n),
    tid('cnv', n),
    AGENT,
    status,
    ord,
    id,
    ord,
    started,
    ended,
  );
  return id;
}

let stepNo = 0;
function step(
  ses: string,
  runId: string,
  at: [number, number | null],
  call?: { name: string; classes: string; args?: string },
) {
  stepNo += 1;
  const id = tid('stp', stepNo);
  run(
    `insert into steps (id, run_id, session_id, ord, kind, status, created_at, ended_at)
     values (?, ?, ?, ?, ?, 'done', ?, ?)`,
    id,
    runId,
    ses,
    stepNo,
    call ? 'tool' : 'model',
    ...at,
  );
  if (call)
    run(
      `insert into tool_calls (step_id, run_id, session_id, agent_id, tool_name, args_json,
         args_digest, classes, view_kind, requested_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, 'tool', 0)`,
      id,
      runId,
      ses,
      AGENT,
      call.name,
      call.args ?? '{}',
      'a'.repeat(64),
      call.classes,
    );
  return id;
}

describe('session facts (L21 §5.9.6)', () => {
  it('gives the status of the whole session and its active time', () => {
    const facts = createSessionFacts(db.db);
    const cases: [string[], string][] = [
      [[], 'completed'],
      [['completed'], 'completed'],
      [['completed', 'failed'], 'failed'],
      [['failed', 'completed'], 'completed'],
      [['completed', 'cancelled'], 'stopped'],
      [['paused'], 'stopped'],
      [['held'], 'stopped'],
      [['interrupted'], 'stopped'],
      [['waiting_approval', 'failed'], 'running'],
      [['waiting_input'], 'running'],
      [['queued'], 'running'],
    ];
    const ids = cases.map(([statuses], n) => {
      const id = session(n + 1);
      for (const status of statuses) runOf(n + 1, status, null, null);
      return id;
    });
    const found = facts.sessions(ids, 0);
    expect(ids.map((id) => found.get(id)?.status)).toEqual(cases.map(([, status]) => status));
  });

  it('adds the time of each run, up to now for one that is still active', () => {
    const id = session(1);
    runOf(1, 'completed', 10 * SECOND, 25 * SECOND);
    runOf(1, 'running', 60 * SECOND, null);
    runOf(1, 'queued', null, null);
    expect(createSessionFacts(db.db).sessions([id, tid('ses', 9)], 70 * SECOND)).toEqual(
      new Map([
        [
          id,
          { title: 'Talk 1', agentId: AGENT, startedAt: 1, activeSeconds: 25, status: 'running' },
        ],
      ]),
    );
  });

  it('gives no agent when the lead of the conversation was deleted', () => {
    const id = session(1, null);
    expect(createSessionFacts(db.db).sessions([id], 0).get(id)?.agentId).toBeNull();
  });
});

describe('step facts (L21 §5.9.8)', () => {
  it('gives each answer of the model with the calls that it made', () => {
    const ses = session(1);
    const first = runOf(1, 'completed', 0, 50);
    const plan = step(ses, first, [0, 10]);
    step(ses, first, [10, 12], { name: 'update_plan', classes: '[]' });
    step(ses, first, [10, 19], {
      name: 'shell',
      classes: '["execute"]',
      args: '{"command":"  pnpm   test --run secret-name"}',
    });
    const reply = step(ses, first, [20, 30]);
    const second = runOf(1, 'failed', 60, 90);
    const before = step(ses, second, [60, 70]);
    const stopped = step(ses, second, [70, 80]);
    step(ses, second, [80, null], { name: 'edit_file', classes: '["write"]' });
    const facts = createStepFacts(db.db).steps(ses);
    const base = { runId: first, kind: 'model', failed: false };
    expect(facts).toEqual([
      {
        ...base,
        id: plan,
        startedAt: 0,
        endedAt: 19,
        tools: [
          { name: 'update_plan', classes: [] },
          { name: 'shell', classes: ['execute'], command: ['pnpm', 'test'] },
        ],
      },
      { ...base, id: reply, startedAt: 20, endedAt: 30, tools: [] },
      { ...base, runId: second, id: before, startedAt: 60, endedAt: 70, tools: [] },
      {
        ...base,
        runId: second,
        id: stopped,
        startedAt: 70,
        endedAt: null,
        failed: true,
        tools: [{ name: 'edit_file', classes: ['write'] }],
      },
    ]);
    // Nothing after the first two words of a command leaves the database.
    expect(JSON.stringify(facts)).not.toContain('secret-name');
  });

  it('knows no command for a call without readable arguments', () => {
    const ses = session(1);
    const id = runOf(1, 'completed', 0, 1);
    const alone = step(ses, id, [0, 1], { name: 'shell', classes: '["later"]' });
    step(ses, id, [1, 2], { name: 'Bash', classes: '["execute"]', args: '{"command":"jest"}' });
    expect(createStepFacts(db.db).steps(ses)).toEqual([
      {
        id: alone,
        runId: id,
        kind: 'tool',
        startedAt: 0,
        endedAt: 2,
        failed: false,
        tools: [
          { name: 'shell', classes: [] },
          { name: 'Bash', classes: ['execute'] },
        ],
      },
    ]);
  });

  it('tells an unknown session from one without steps', () => {
    expect(createStepFacts(db.db).steps(tid('ses', 9))).toBeNull();
    expect(createStepFacts(db.db).steps(session(1))).toEqual([]);
  });
});

describe('names for the reports (L21 §5.9.5)', () => {
  const names = () =>
    createNameSource({
      db: db.db,
      agents: {
        tombstone: (id) =>
          id === OLD_AGENT
            ? {
                id,
                name: 'Lin',
                mascot: { seed: 's', shape: 'bean', hue: 'fog', accessory: 'none' },
                deletedAt: 1,
              }
            : null,
      },
      providers: {
        connection: (id) =>
          id === LOCAL
            ? {
                id,
                brand: 'ollama',
                name: 'Studio',
                baseUrl: null,
                catalogueProvider: null,
                enabled: true,
                removable: true,
                status: 'connected',
                defaultCredentialId: null,
                defaultCredentialKind: 'local',
              }
            : undefined,
      },
    });

  it('names an agent with its role, a deleted one from its tombstone and no other', () => {
    expect(names().agents([AGENT, OLD_AGENT, tid('agt', 9)])).toEqual(
      new Map([
        [AGENT, { name: 'Ada', role: 'Writer' }],
        [OLD_AGENT, { name: 'Lin' }],
      ]),
    );
  });

  it('gives owner and name only for a project with a forge', () => {
    const add = (id: string, forge: string, owner: string) =>
      run(
        `insert into repos (id, path, name, owner, forge, object_format, default_branch, created_at,
           updated_at) values (?, ?, 'koda', ?, ?, 'sha1', 'main', 0, 0)`,
        id,
        `/${id}`,
        owner,
        forge,
      );
    add(tid('rep', 1), 'github', 'acme');
    add(tid('rep', 2), 'local', 'local');
    expect(names().projects([tid('rep', 1), tid('rep', 2), tid('rep', 3)])).toEqual(
      new Map([
        [tid('rep', 1), { name: 'koda', slug: 'acme/koda' }],
        [tid('rep', 2), { name: 'koda' }],
      ]),
    );
  });

  it('R4671: shortens the names of a project in nested groups to what a report row holds', () => {
    // Both parts are valid for a project (L20 §2.1).
    const owner = `${'group-'.repeat(40)}team`;
    const name = `${'service-'.repeat(27)}api`;
    const { label, sublabel: slug } = UsageBreakdownRowSchema.shape;
    const add = (id: string, forge: string, called: string) =>
      run(
        `insert into repos (id, path, name, owner, forge, object_format, default_branch, created_at,
           updated_at) values (?, ?, ?, ?, ?, 'sha1', 'main', 0, 0)`,
        id,
        `/${id}`,
        called,
        owner,
        forge,
      );
    add(tid('rep', 1), 'gitlab', name);
    add(tid('rep', 2), 'local', name);
    // The cut falls inside a character of two units.
    add(tid('rep', 3), 'local', `x${'\u{1F680}'.repeat(100)}y`);
    const found = names().projects([tid('rep', 1), tid('rep', 2), tid('rep', 3)]);
    expect(found.size).toBe(3);
    for (const row of found.values()) {
      expect(label.safeParse(row.name).success).toBe(true);
      expect(slug.safeParse(row.slug).success).toBe(true);
      expect(row.name).not.toMatch(/[\uD800-\uDFFF]/u);
      expect(row.name.startsWith('…')).toBe(true);
    }
    expect(found.get(tid('rep', 1))?.slug).toMatch(new RegExp(`^….*/${name}$`));
  });

  it('names a connection and says when it runs locally', () => {
    expect(names().connections([LOCAL, tid('prv', 2)])).toEqual(
      new Map([[LOCAL, { brand: 'ollama', name: 'Studio', local: true }]]),
    );
  });
});
