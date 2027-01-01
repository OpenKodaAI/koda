import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRedactor } from '../secrets';
import { createEventStore } from '../db';
import { fullDisk, migratedTestDb, type MigratedTestDb } from '../db/testing';
import { createGuardrailsPolicy, type GuardrailsPolicy } from './module';
import { deliverMessage } from './external';
import { realpathAll } from './paths/resolve';
import type { IntegrationDecision, DecisionInput, ToolFacts } from './ports';
import {
  DATA_DIR,
  FakeCoveredRows,
  FakeEnvironment,
  FakeRunFacts,
  fakeTools,
  HOME,
  runFacts,
  sessionId,
} from './testing';

const S1 = sessionId(1);

const TOOLS = fakeTools({
  run_tests: { classes: ['execute'] },
  web_fetch: { classes: ['network'] },
  read_file: { classes: ['read'] },
  slack__post: { classes: ['send'] },
  shell: { classes: ['execute'], dynamicClasses: true },
});

describe('guardrails policy over the database (L09)', () => {
  let t: MigratedTestDb;
  let covered: FakeCoveredRows;
  let env: FakeEnvironment;
  let runs: FakeRunFacts;
  let g: GuardrailsPolicy;
  let integration: IntegrationDecision | null;
  const lookupIntegration = vi.fn<NonNullable<ToolFacts['integration']>>(() => integration);

  beforeEach(() => {
    t = migratedTestDb();
    // Store tests: sessions, runs and agents are other modules' rows; their FKs are not under test.
    t.db.conn.pragma('foreign_keys = OFF');
    covered = new FakeCoveredRows();
    env = new FakeEnvironment();
    runs = new FakeRunFacts().add(runFacts());
    g = createGuardrailsPolicy({
      redactor: createRedactor(),
      db: t.db,
      feed: t.feed,
      events: createEventStore({ db: t.db, clock: t.clock, ids: t.ids }),
      clock: t.clock,
      ids: t.ids,
      covered,
      machine: {
        home: HOME,
        caseInsensitive: false,
        // Realpathed as compose's `machineDenylist` does (MachineFacts contract): `explain`
        // resolves its path argument on the real file system, where the fake home's ancestors
        // differ per OS (macOS `/home` is `/System/Volumes/Data/home`, Windows adds a drive).
        denylist: () => realpathAll([DATA_DIR, `${HOME}/.ssh`], { flavour: 'posix' }),
        vaultUnlocked: () => covered.unlocked(),
      },
      env,
      runs,
      tools: {
        lookup(name, owner) {
          if (name === 'bridge__call')
            return { classes: [], dynamicClasses: false, integration: lookupIntegration };
          return TOOLS.lookup(name, owner);
        },
      },
      shellTarget: 'posix',
      auditRetentionDays: () => 90,
    });
  });
  afterEach(() => t.close());

  const input = (toolName: string, args: Record<string, unknown> = {}): DecisionInput => ({
    runId: 'run_01',
    stepId: 'stp_01',
    agentId: 'agt_01',
    sessionId: S1,
    toolName,
    classes: TOOLS.lookup(toolName)?.classes ?? [],
    argsDigest: 'd'.repeat(64),
    args,
  });

  it('L15 AC 17 / L09 §5.6.5: an app write asks even for a preauthorized reply and preserves denials', () => {
    runs.add(runFacts());
    const grant = { access: 'write' as const, askFirst: false, replyInPlace: true };
    integration = { grant, classes: ['send'], replyInPlace: true };
    const call = { ...input('bridge__call'), mcpApp: true as const };
    expect(g.guardrails.decide(call)).toMatchObject({
      decision: 'ask',
      taint: 'tainted',
      alwaysOffered: false,
      audit: { principal: 'agent:agt_01' },
      effectiveMode: 'ask',
      details: { external: true },
    });
    integration = null;
    expect(g.guardrails.decide(call).decision).toBe('deny');
  });

  it('L09 AC 7 a live grant limits classes and overrides an allow rule on every decision', async () => {
    const grant = { access: 'write' as const, askFirst: true, replyInPlace: false };
    integration = { grant, classes: ['write'] };
    const call = input('bridge__call', { koda_account: 'acc_current' });
    await g.rules.create(
      { effect: 'allow', matcher: { kind: 'tool' }, toolName: call.toolName },
      'local-desktop',
    );
    expect(g.guardrails.decide(call).reasonCodes).toContain('grant_ask_first');
    expect(lookupIntegration).toHaveBeenLastCalledWith(
      call.args,
      expect.objectContaining({
        agentId: call.agentId,
        sessionId: call.sessionId,
        runId: call.runId,
      }),
      call.stepId,
    );
    integration = { grant: { ...grant, access: 'read' }, classes: ['write'] };
    expect(g.guardrails.decide(call).reasonCodes).toContain('grant_read_only');
    integration = null;
    expect(g.guardrails.decide(call).decision).toBe('deny');
  });
  it('L16 AC 33 and L09 AC 25 external read asks on each call and reply exception only bypasses ask-first', () => {
    runs.add(
      runFacts({ instructionSource: 'external', conversationId: 'cnv_01JF0000000000000000000000' }),
    );
    const grant = { access: 'write' as const, askFirst: true, replyInPlace: true };
    const call = input('bridge__call');
    integration = { grant, classes: ['send'], replyInPlace: true };
    expect(g.guardrails.decide(call).decision).toBe('allow');
    integration = {
      grant: { ...grant, replyInPlace: false },
      classes: ['send'],
      replyInPlace: true,
    };
    expect(g.guardrails.decide(call).reasonCodes).toContain('grant_ask_first');
    integration = { grant, classes: ['read', 'network'], externalRead: true };
    for (let i = 0; i < 2; i++)
      expect(g.guardrails.decide(call)).toMatchObject({
        decision: 'ask',
        reasonCodes: ['external_read'],
        alwaysOffered: false,
      });
  });
  it('L09 AC 25: only committed pre-authorised sends establish first use and a known recipient', () => {
    const recipient = { integrationId: 'telegram', accountId: 'acc_1', target: 'group' };
    const call = input('bridge__call');
    const grant = { access: 'write' as const, askFirst: true, replyInPlace: true };
    integration = { grant, classes: ['send'], replyInPlace: true, recipient };
    const decision = g.guardrails.decide(call);
    expect(decision.reasonCodes).toEqual(['preauthorised_send']);
    const recorded = () => [
      g.firstUse.recorded(call.agentId, call.toolName, 'send'),
      g.firstUse.recipientKnown(call.agentId, recipient),
    ];
    expect(recorded()).toEqual([false, false]);
    expect(() =>
      t.db.write((tx) => {
        g.guardrails.recordDecision(tx, call, decision, null);
        throw new Error('rollback');
      }),
    ).toThrow('rollback');
    expect(recorded()).toEqual([false, false]);
    integration = { ...integration, replyInPlace: false };
    const ask = g.guardrails.decide(call);
    expect(ask.decision).toBe('ask');
    t.db.write((tx) => g.guardrails.recordDecision(tx, call, ask, null));
    expect(recorded()).toEqual([false, false]);
    t.db.write((tx) => g.guardrails.recordDecision(tx, call, decision, null));
    expect(recorded()).toEqual([true, true]);
    expect(g.firstUse.recipientKnown(call.agentId, { ...recipient, target: 'other' })).toBe(false);
  });
  it('L09 AC 57 forces external record approval and distinguishes a global skill from an allow rule', () => {
    runs.add(
      runFacts({ instructionSource: 'external', conversationId: 'cnv_01JF0000000000000000000000' }),
    );
    for (const name of ['remember', 'forget_memory', 'create_skill', 'revise_skill']) {
      expect(g.guardrails.decide(input(name))).toMatchObject({
        decision: 'ask',
        reasonCodes: expect.arrayContaining(['protected_record']),
        details: { external: true },
        alwaysOffered: false,
      });
    }
    runs.add(runFacts());
    expect(g.guardrails.decide(input('create_skill', { scope: 'global' }))).toMatchObject({
      decision: 'ask',
      details: { global: true },
    });
  });
  it('N1: fresh and retried decisions never expose userinfo in approval details or rule proposals', () => {
    const marker = 'fixture-redaction-boundary';
    const args = { command: `node --version https://${marker}@example.test` };
    const result = g.guardrails.decide(input('shell', args));
    expect(result.decision).toBe('ask');
    expect(JSON.stringify(result.details).includes(marker)).toBe(false);
    expect(result.proposedRule).toBeNull();
    expect(result.alwaysOffered).toBe(false);
    const explanation = g.guardrails.explain(S1, 'shell', args);
    expect(JSON.stringify(explanation).includes(marker)).toBe(false);
    expect(explanation.alwaysOffered).toBe(false);
  });

  it('L09 AC 33: every executed call writes exactly one guardrail_decisions row in its transaction', () => {
    const call = input('run_tests');
    const decision = g.guardrails.decide(call);
    t.db.write((tx) => g.guardrails.recordDecision(tx, call, decision, null));
    const page = g.audit.list({ runId: 'run_01' });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      toolName: 'run_tests',
      decision: 'ask',
      reasonCodes: ['mode_ask'],
    });
    const row = t.db.conn.prepare('SELECT * FROM guardrail_decisions').get() as Record<
      string,
      unknown
    >;
    expect(Object.values(row)).not.toContain(JSON.stringify(call.args));
  });

  it('L09 AC 9 and §5.19: a signed allow rule applies; unsigned or tampered allow rules never do; ask rules always do', async () => {
    const created = await g.rules.create(
      { effect: 'allow', matcher: { kind: 'tool' }, toolName: 'run_tests' },
      'local-desktop',
    );
    expect(g.guardrails.decide(input('run_tests'))).toMatchObject({
      decision: 'allow',
      ruleId: created.value.id,
    });
    t.db.conn.prepare("UPDATE guardrail_rules SET mac = 'unsigned'").run();
    expect(g.guardrails.decide(input('run_tests')).decision).toBe('ask');
    t.db.conn
      .prepare(
        `INSERT INTO guardrail_rules (id, effect, matcher, tool_name, status, source, created_by, created_at)
         VALUES ('rul_01J00000000000000000000001', 'ask', '{"kind":"tool"}', 'web_fetch', 'active', 'settings', 'x', 0)`,
      )
      .run();
    expect(g.guardrails.decide(input('web_fetch')).reasonCodes).toEqual(['rule_ask']);
  });

  it('L09 AC 37: an allow rule applies only while the vault is unlocked; creating one while locked fails vault.locked', async () => {
    await g.rules.create(
      { effect: 'allow', matcher: { kind: 'tool' }, toolName: 'run_tests' },
      'local-desktop',
    );
    covered.locked = true;
    expect(g.guardrails.decide(input('run_tests')).decision).toBe('ask');
    await expect(
      g.rules.create(
        { effect: 'ask', matcher: { kind: 'tool' }, toolName: 'web_fetch' },
        'local-desktop',
      ),
    ).rejects.toMatchObject({ code: 'vault.locked' });
  });

  it('L09 AC 79 (overlay half), §5.19: deleting an allow rule while locked revokes it through an overlay row', async () => {
    const created = await g.rules.create(
      { effect: 'allow', matcher: { kind: 'tool' }, toolName: 'run_tests' },
      'local-desktop',
    );
    covered.locked = true;
    await g.rules.remove(created.value.id, 'local-desktop');
    covered.locked = false;
    expect(g.guardrails.decide(input('run_tests')).decision).toBe('ask');
    expect(g.rules.list({}).items).toHaveLength(1);
  });

  it('L09 AC 18 (rule half): a pending_confirmation rule matches nothing until confirmed', async () => {
    const pending = await g.rules.create(
      { effect: 'allow', matcher: { kind: 'tool' }, toolName: 'run_tests' },
      'device:dev_1',
      { source: 'approval', pending: true },
    );
    expect(pending.value.status).toBe('pending_confirmation');
    expect(g.guardrails.decide(input('run_tests')).decision).toBe('ask');
    await g.rules.confirm(pending.value.id, true, 'local-desktop');
    expect(g.guardrails.decide(input('run_tests')).decision).toBe('allow');
    await expect(g.rules.confirm(pending.value.id, true, 'local-desktop')).rejects.toMatchObject({
      code: 'rule.not_pending',
    });
  });

  it('L09 AC 39: neither an agent nor a device writes or changes the rule of an automation', async () => {
    const automationId = t.ids.next('aut');
    t.db.conn
      .prepare(
        `insert into automations (id, owner_kind, author_kind, name, prompt, trigger_kind, cron, tz,
           overlap, created_at, updated_at)
         values (?, 'workspace', 'user', 'Notes', 'Post it', 'schedule', '0 9 * * *', 'UTC', 'skip', 0, 0)`,
      )
      .run(automationId);
    const rule = {
      automationId,
      effect: 'allow',
      matcher: { kind: 'recipient', integrationId: 'slack', accountId: 'acc_1', target: 'C0ENG' },
      appliesUnattended: true,
    } as Parameters<typeof g.rules.create>[0];
    const others = [
      'agent:agt_01JF0000000000000000000000',
      'device:dev_01JF0000000000000000000000',
      'system',
    ] as const;
    const forbidden = { code: 'rpc.forbidden' };
    for (const by of others)
      await expect(g.rules.create(rule, by)).rejects.toMatchObject(forbidden);
    const { value } = await g.rules.create(rule, 'local-desktop');
    for (const by of others)
      await expect(g.rules.update(value.id, { enabled: false }, by)).rejects.toMatchObject(
        forbidden,
      );
    expect(g.rules.list({}).items).toMatchObject([{ id: value.id, enabled: true }]);
  });

  it('rule validation and the 500-row limit go through createRule', async () => {
    await expect(
      g.rules.create({ effect: 'allow', matcher: { kind: 'host', host: '*' } }, 'local-desktop'),
    ).rejects.toMatchObject({ code: 'rule.too_broad' });
    for (let i = 0; i < 500; i++) {
      t.db.conn
        .prepare(
          `INSERT INTO guardrail_rules (id, effect, matcher, status, source, created_by, created_at)
           VALUES (?, 'ask', '{"kind":"host","host":"a.example"}', 'active', 'settings', 'x', 0)`,
        )
        .run(`rul_${String(i).padStart(26, '0')}`);
    }
    await expect(
      g.rules.create(
        { effect: 'ask', matcher: { kind: 'host', host: 'b.example' } },
        'local-desktop',
      ),
    ).rejects.toMatchObject({ code: 'rule.limit_reached' });
    const first = g.rules.list({});
    expect(first.items).toHaveLength(500);
  });

  it('L09 AC 62 carries taint into a delivered session before the next send', () => {
    t.db.write((tx) =>
      deliverMessage(
        'message',
        'tainted',
        () => g.taint.raise(S1, 'tainted', 'delivery', tx),
        (text) => text,
      ),
    );
    expect(g.taint.state(S1)).toBe('tainted');
    expect(g.guardrails.decide(input('slack__post')).reasonCodes).toContain('tainted_sensitive');
  });
  it('L09 AC 70: deleting a tainted session row with a foreign connection leaves it tainted for this process', () => {
    t.db.write((tx) => g.taint.raise(S1, 'tainted', 'web_fetch', tx));
    expect(g.taint.state(S1)).toBe('tainted');
    t.db.conn.prepare('DELETE FROM session_taint').run();
    expect(g.taint.state(S1)).toBe('tainted');
    expect(g.guardrails.decide(input('slack__post')).reasonCodes).toContain('tainted_sensitive');
  });

  it('lists a source once, so a page that is read again pushes no other source out', () => {
    t.db.write((tx) => {
      g.taint.raise(S1, 'tainted', 'web_fetch', tx);
      for (let n = 0; n < 200; n += 1) g.taint.raise(S1, 'tainted', 'computer:cus_1', tx);
    });
    expect(g.taint.sources(S1)).toEqual(['web_fetch', 'computer:cus_1']);
    expect(g.taint.sources('ses_other')).toEqual([]);
  });

  it('L09 AC 23: /clear makes the session clean; a file a tainted run wrote stays marked until it changes or is cleared', () => {
    t.db.write((tx) => {
      g.taint.raise(S1, 'tainted', 'web_fetch', tx);
      g.taint.markFile(
        { path: '/w/a.txt', hostId: null, sha256: 'a'.repeat(64), sessionId: S1, runId: 'run_01' },
        tx,
      );
    });
    t.db.write((tx) => g.taint.clear(S1, tx));
    expect(g.taint.state(S1)).toBe('clean');
    expect(g.taint.fileMarked('/w/a.txt', null, 'a'.repeat(64))).toBe(true);
    expect(g.taint.fileMarked('/w/a.txt', null, 'b'.repeat(64))).toBe(false);
    g.taint.clearFileTaint('/w/a.txt', null, 'local-desktop');
    expect(g.taint.fileMarked('/w/a.txt', null, 'a'.repeat(64))).toBe(false);
    // An untainted session's writes are never marked.
    t.db.write((tx) =>
      g.taint.markFile(
        { path: '/w/b.txt', hostId: null, sha256: 'a'.repeat(64), sessionId: S1, runId: 'run_01' },
        tx,
      ),
    );
    expect(g.taint.fileMarked('/w/b.txt', null, 'a'.repeat(64))).toBe(false);
  });

  it('adv-m3 guardrails #13: a file-tool write marks the file in a tainted session and drops the mark otherwise', () => {
    const write = (sessionId: string, sha: string) =>
      t.db.write((tx) =>
        g.taint.fileWritten(
          { path: '/w/n.md', hostId: null, sha256: sha, sessionId, runId: 'run_01' },
          tx,
        ),
      );
    t.db.write((tx) => g.taint.raise(S1, 'tainted', 'web_fetch', tx));
    write(S1, 'a'.repeat(64));
    expect(g.taint.fileMarked('/w/n.md', null, 'a'.repeat(64))).toBe(true);
    write(sessionId(9), 'b'.repeat(64));
    expect(g.taint.fileMarked('/w/n.md', null, 'a'.repeat(64))).toBe(false);
    expect(g.taint.fileMarked('/w/n.md', null, 'b'.repeat(64))).toBe(false);
  });

  it('L09 AC 46 (seed half): a handoff or rewind of a tainted session starts tainted', () => {
    t.db.write((tx) => g.taint.raise(S1, 'tainted', 'web_fetch', tx));
    t.db.write((tx) => g.taint.seed(S1, sessionId(2), tx));
    expect(g.taint.state(sessionId(2))).toBe('tainted');
    t.db.write((tx) => g.taint.seed(sessionId(3), sessionId(4), tx));
    expect(g.taint.state(sessionId(4))).toBe('clean');
    // A list of tools is asked for before a session exists.
    for (const none of ['', sessionId(99)]) expect(g.taint.state(none)).toBe('clean');
  });

  it('L09 AC 23: copies retain source provenance only on the same host and for equal content', () => {
    const sha256 = 'a'.repeat(64);
    const original = { path: '/w/source', hostId: null, sha256, sessionId: S1, runId: 'run_01' };
    t.db.write((tx) => {
      g.taint.raise(S1, 'tainted', 'web_fetch', tx);
      g.taint.markFile(original, tx);
    });
    t.db.write((tx) => g.taint.clear(S1, tx));
    const copy = (hostId: string | null, digest = sha256, from?: string) =>
      t.db.write((tx) =>
        g.taint.filesChanged(
          {
            hostId,
            runId: 'run_02',
            sessionId: S1,
            files: [{ path: '/w/dest', sha256: digest, ...(from === undefined ? {} : { from }) }],
          },
          tx,
        ),
      );
    copy('other');
    expect(g.taint.fileMarked('/w/dest', 'other', sha256)).toBe(false);
    copy(null);
    expect(g.taint.fileMarked('/w/dest', null, sha256)).toBe(true);
    expect(g.taint.fileMarked('/w/source', null, sha256)).toBe(true);
    copy(null, 'b'.repeat(64));
    expect(g.taint.fileMarked('/w/dest', null, sha256)).toBe(false);
    copy(null, sha256, '/w/clean');
    expect(g.taint.fileMarked('/w/dest', null, sha256)).toBe(false);
    copy(null, sha256, '/w/source');
    expect(g.taint.fileMarked('/w/dest', null, sha256)).toBe(true);
    expect(g.taint.fileMarked('/w/source', null, sha256)).toBe(false);
  });

  it('L09 AC 22: exact search URLs are matched by digest and only redacted display text is stored', () => {
    const raw = 'https://fixture-user@docs.example.test/guide#top';
    t.db.write((tx) => {
      g.taint.recordUrl('run_01', raw, 'search', tx);
      g.taint.recordUrl('run_01', 'ftp://docs.example.test/guide', 'search', tx);
    });
    const rows = t.db.conn.prepare('select url,source from run_urls').all();
    expect(rows).toEqual([{ url: 'https://docs.example.test/guide', source: 'search' }]);
    expect(g.taint.urlFree('run_01', raw)).toBe(true);
    expect(g.taint.urlFree('run_01', 'https://docs.example.test/guide')).toBe(false);
    expect(g.taint.urlFree('run_02', raw)).toBe(false);
  });

  it('L09 AC 22: only the exact URL of a search result is free; proxy.golang.org is write-capable and not allowed while tainted', () => {
    t.db.write((tx) => {
      g.taint.raise(S1, 'tainted', 'web_fetch', tx);
      g.taint.recordUrl('run_01', 'HTTPS://Docs.Example:443/a?q=1#frag', 'search', tx);
    });
    expect(
      g.guardrails.decide(input('web_fetch', { url: 'https://docs.example/a?q=1' })).decision,
    ).toBe('allow');
    const other = g.guardrails.decide(input('web_fetch', { url: 'https://docs.example/a?q=2' }));
    expect(other).toMatchObject({ decision: 'ask', reasonCodes: ['tainted_new_url'] });
    expect(other.details?.rows.map((r) => r.value)).toContain('https://docs.example/a?q=2');
    const tainted = g.egress.allowedHosts({
      agentId: 'agt_01',
      repoId: null,
      restricted: true,
      rules: [],
    });
    expect(tainted.has('proxy.golang.org')).toBe(false);
    expect(tainted.get('pypi.org')).toBe('fetch-only');
    const attended = g.egress.allowedHosts({
      agentId: 'agt_01',
      repoId: null,
      restricted: false,
      rules: [],
    });
    expect(attended.get('proxy.golang.org')).toBe('write-capable');
  });

  it('adv-m3 guardrails #25: an automation-scoped rule never applies outside its automation', () => {
    t.db.conn
      .prepare(
        `insert into guardrail_rules (id, agent_id, automation_id, effect, matcher, tool_name,
           applies_unattended, status, source, created_by, enabled, match_count, created_at, mac)
         values ('rul_auto', null, 'aut_1', 'ask', '{"kind":"tool"}', 'web_fetch', 0, 'active',
           'automation_editor', 'local-desktop', 1, 0, 0, 'x')`,
      )
      .run();
    expect(g.rules.compiled('agt_01').some((r) => r.id === 'rul_auto')).toBe(false);
  });

  it('adv-m3 guardrails #21: wildcard host rules allow and ask for matching hosts', () => {
    const rule = (effect: 'allow' | 'ask', host: string) => ({
      id: `rul_${effect}`,
      effect,
      matcher: { kind: 'host' as const, host },
      toolName: null,
      appliesUnattended: false,
    });
    const q = (rules: ReturnType<typeof rule>[], restricted = false) => ({
      agentId: 'agt_01',
      repoId: null,
      restricted,
      rules,
    });
    expect(g.egress.hostClass(q([]), 'a.corp.example')).toBeNull();
    const repo = { ...q([]), repoId: 'rep_1', remoteHosts: ['a.corp.example'] };
    expect(g.egress.hostClass(repo, 'a.corp.example')).toBe('write-capable');
    expect(g.egress.hostClass({ ...repo, restricted: true }, 'a.corp.example')).toBeNull();
    expect(
      g.egress.hostClass({ ...repo, rules: [rule('ask', '*.corp.example')] }, 'a.corp.example'),
    ).toBeNull();
    expect(g.egress.hostClass(q([rule('allow', '*.corp.example')]), 'A.corp.example.')).toBe(
      'write-capable',
    );
    expect(g.egress.hostClass(q([rule('allow', '*.corp.example')]), 'corp.example')).toBeNull();
    expect(
      g.egress.hostClass(q([rule('allow', '*.corp.example')], true), 'a.corp.example'),
    ).toBeNull();
    expect(g.egress.hostClass(q([rule('ask', '*.pypi.org')]), 'files.pypi.org')).toBeNull();
    expect(g.egress.hostClass(q([]), 'pypi.org')).toBe('fetch-only');
    expect(g.egress.hostClass(q([rule('ask', '*.org')]), 'pypi.org')).toBeNull();
  });

  it('egress lists: user entries are validated, signed, listed and removable', async () => {
    await expect(
      g.egress.add({ host: 'not a host', class: 'fetch-only', scope: 'global' }, 'local-desktop'),
    ).rejects.toMatchObject({ code: 'egress.invalid_host' });
    await g.egress.add(
      { host: 'Mirror.Example', class: 'fetch-only', scope: 'agent', scopeId: 'agt_01' },
      'local-desktop',
    );
    const hosts = g.egress.allowedHosts({
      agentId: 'agt_01',
      repoId: null,
      restricted: true,
      rules: [],
    });
    expect(hosts.get('mirror.example')).toBe('fetch-only');
    covered.locked = true;
    expect(
      g.egress
        .allowedHosts({ agentId: 'agt_01', repoId: null, restricted: true, rules: [] })
        .has('mirror.example'),
    ).toBe(false);
    g.egress.remove(
      { host: 'mirror.example', class: 'fetch-only', scope: 'agent', scopeId: 'agt_01' },
      'local-desktop',
    );
    expect(g.egress.list({ scope: 'agent' }).items).toHaveLength(0);
  });

  it('L09 AC 4: a false flag removes its class from the visible classes; plan hides write-capable classes', () => {
    runs.add(runFacts({ flags: { send: false, spend: true, delete: true, publish: true } }));
    expect(g.guardrails.visibleClasses('run_01')).not.toContain('send');
    runs.add(runFacts({ conversationMode: 'plan' }));
    expect(g.guardrails.visibleClasses('run_01')).toEqual(['read', 'network']);
  });

  it('explain: unknown session and unknown tool fail; a known call returns the dry-run decision', () => {
    expect(() => g.guardrails.explain('ses_missing', 'run_tests', {})).toThrow(/session.not_found/);
    expect(() => g.guardrails.explain(S1, 'nope', {})).toThrow(/tool.not_found/);
    expect(g.guardrails.explain(S1, 'read_file', { path: `${HOME}/.ssh/id` })).toMatchObject({
      decision: 'deny',
      reasons: ['denylisted_path'],
      alwaysOffered: false,
    });
  });

  it('L09 AC 34 and L09 AC 51 share the current CLI projection and mode cap', () => {
    const base = g.guardrails.enforcement('agt_01', undefined);
    runs.runtimes.set('agt_01', 'codex');
    Object.assign(env, {
      runtimeEnforcement: (agentId: string, hostId?: string, sessionId?: string) =>
        sessionId === S1
          ? {
              ...base,
              agentId,
              runtime: 'codex',
              target: hostId,
              guarantee: 'partial',
            }
          : undefined,
    });
    expect(g.guardrails.enforcement('agt_01', 'hst_01', S1)).toMatchObject({
      runtime: 'codex',
      target: 'hst_01',
      guarantee: 'partial',
    });
    runs.add(runFacts({ runtime: 'codex', conversationMode: 'full-access', runtimeMax: 'ask' }));
    expect(g.guardrails.decide(input('run_tests')).effectiveMode).toBe('ask');
    runs.add(runFacts({ runtime: 'codex', conversationMode: 'full-access', runtimeMax: 'plan' }));
    expect(g.guardrails.effectiveMode('run_01')).toBe('plan');
  });

  it('L09 AC 34 (native half): enforcement returns the native matrix column unchanged', () => {
    const view = g.guardrails.enforcement('agt_01', undefined);
    expect(view).toMatchObject({ runtime: 'native', guarantee: 'full' });
    expect(view.rows.length).toBeGreaterThan(0);
    expect(() => g.guardrails.enforcement('agt_missing', undefined)).toThrow(/agent.not_found/);
    expect(() => g.guardrails.enforcement('agt_missing', undefined, S1)).toThrow(
      /runtime.blocked_by_policy/,
    );
  });

  it('an unknown run is denied, in plan, fail closed', () => {
    expect(g.guardrails.decide({ ...input('run_tests'), runId: 'run_missing' })).toMatchObject({
      decision: 'deny',
      effectiveMode: 'plan',
    });
  });

  it('§5.17: decisions older than the retention are pruned daily', () => {
    const call = input('run_tests');
    t.db.write((tx) => g.guardrails.recordDecision(tx, call, g.guardrails.decide(call), null));
    g.start();
    t.clock.advance(91 * 86_400_000);
    expect(g.audit.list({}).items).toHaveLength(0);
    g.stop();
  });

  it('R5769: a daily prune that failed is done the next day', () => {
    const call = input('run_tests');
    t.db.write((tx) => g.guardrails.recordDecision(tx, call, g.guardrails.decide(call), null));
    g.start();
    t.clock.advance(90 * 86_400_000);
    const room = fullDisk(t.db);
    expect(() => t.clock.advance(86_400_000)).toThrow(
      expect.objectContaining({ code: 'storage.disk_full' }),
    );
    room();
    t.clock.advance(86_400_000);
    expect(g.audit.list({}).items).toHaveLength(0);
    g.stop();
  });
});
