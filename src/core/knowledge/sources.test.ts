import { createRedactor } from '../secrets';
import { idSchema } from '@koda/contracts/schemas/ids';
const itemId = idSchema('kno');
import { afterEach, expect, it, vi } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { KodaError } from '../kernel';
import { harness, caller } from './test-harness';
import { createKnowledge, type ConnectorAccount, type KnowledgeDeps } from './index';
import { digest } from './fetch';
import { createGuardrailsPolicy, type RunPolicyFacts } from '../guardrails';

const end: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const done of end.splice(0).reverse()) await done();
});
function setup() {
  const t = migratedTestDb(),
    run = seedToolRun(t),
    h = harness(t, run, end);
  const agentId = run.agentId;
  const fetchFile = vi.fn<ConnectorAccount['fetchFile']>(async () => ({
    bytes: Buffer.from('postal page'),
  }));
  const acc: ConnectorAccount = {
    id: t.ids.next('acc'),
    brand: 'notion',
    mode: 'mcp',
    browse: async () => [],
    fetchFile,
  };
  let listener: Parameters<NonNullable<KnowledgeDeps['accountChange']>>[0];
  h.d.accountChange = (fn) => {
    listener = fn;
    return () => {};
  };
  h.d.accounts = () => [acc];
  const k = createKnowledge(h.d);
  end.push(k.close);
  k.start();
  const s = k.service;
  async function connect() {
    const result = await s.connect(
      {
        agentId,
        accountId: idSchema('acc').parse(acc.id),
        brand: acc.brand,
        selection: [{ externalId: 'first', name: 'One' }],
      },
      caller,
    );
    await h.drain();
    return itemId.parse(result.value.id);
  }
  return {
    ...h,
    t,
    k,
    s,
    agentId,
    fetchFile,
    connect,
    acc,
    change: (reason: 'removed' | 'expired') => listener(acc.id, reason),
  };
}
it('L13 AC 16, L13 AC 17, L13 AC 29: re-fetches MCP pages, reuses their index and stops syncing after account removal', async () => {
  const h = setup();
  await h.model();
  h.acc.fetchAvailable = false;
  await expect(h.connect()).rejects.toMatchObject({ code: 'knowledge.source_unavailable' });
  h.acc.fetchAvailable = true;
  const id = await h.connect();
  h.embed.mockClear();
  h.t.clock.advance(26 * 3600000);
  await h.drain();
  expect(h.fetchFile).toHaveBeenCalledTimes(2);
  expect(h.embed).not.toHaveBeenCalled();
  h.fetchFile.mockResolvedValue({ bytes: Buffer.from('postal edits') });
  h.t.clock.advance(26 * 3600000);
  await h.drain();
  expect(h.embed).toHaveBeenCalledTimes(1);
  h.change('removed');
  h.t.clock.advance(26 * 3600000);
  await h.drain();
  expect(await h.s.get({ id }, caller)).toMatchObject({ needs: 'connect', nextSyncAt: null });
  expect(h.fetchFile).toHaveBeenCalledTimes(3);
  expect((await h.k.retrieve(h.query))[0]?.text).toContain('edits');
  h.acc.id = h.t.ids.next('acc');
  expect(await h.connect()).toBe(id);
  expect(await h.s.list({ agentId: h.agentId }, caller)).toHaveLength(1);
  expect((await h.s.get({ id }, caller)).nextSyncAt).not.toBeNull();
});
it('L13 AC 18: reports one account failure and disables the daily schedule', async () => {
  const h = setup();
  h.fetchFile.mockRejectedValue(new KodaError('integrations.account_expired'));

  const id = await h.connect();
  h.change('expired');
  expect(await h.s.get({ id }, caller)).toMatchObject({
    status: 'failed',
    error: { key: 'integrations.account_expired' },
    nextSyncAt: null,
  });
  expect(
    h.t.db.conn
      .prepare("SELECT count(*) FROM events WHERE name='knowledge.index_failed'")
      .pluck()
      .get(),
  ).toBe(1);
});
it('L13 AC 24: Drive retains its prior index across empty deltas and embeds a changed export only', async () => {
  const h = setup();
  await h.model();
  h.acc.mode = 'native';
  h.acc.brand = 'google-drive';
  const files = [{ externalId: 'doc', name: 'Page', mime: 'application/vnd.google-apps.document' }];
  const changes = vi
    .fn<NonNullable<ConnectorAccount['changes']>>()
    .mockResolvedValueOnce({ files, cursor: 'a' })
    .mockResolvedValueOnce({ files: [], cursor: 'a', removed: [] })
    .mockResolvedValue({ files, cursor: 'b', removed: [] });
  h.acc.changes = changes;
  h.fetchFile
    .mockResolvedValueOnce({ bytes: Buffer.from('<p>Postal city</p>') })
    .mockResolvedValue({ bytes: Buffer.from('<p>Postal change</p>') });
  const id = await h.connect();
  expect(h.fetchFile).toHaveBeenCalledWith('doc', 'text/html', expect.anything());
  h.embed.mockClear();
  const probe = vi.spyOn(h.d.media, 'probe');
  await h.s.syncNow({ id }, caller);
  await h.drain();
  expect(probe).not.toHaveBeenCalled();
  expect(h.embed).not.toHaveBeenCalled();
  expect(changes).toHaveBeenLastCalledWith(expect.anything(), 'a', expect.anything());
  await h.s.syncNow({ id }, caller);
  await h.drain();
  expect(h.embed).toHaveBeenCalledTimes(1);
  expect((await h.k.retrieve(h.query))[0]?.text).toContain('change');
});
it('L13 AC 20: confirms 1.2M new tokens before embedding and resumes budget pauses from the last committed batch', async () => {
  const h = setup();
  await h.model();
  const path = join(h.t.dir, 'picked');
  await mkdir(path);
  await writeFile(join(path, 'one.txt'), 'input');
  h.paths.redeem.mockReturnValue({ path, kind: 'directory' });
  h.passageTokens.mockReturnValue(800);
  const chunks = Array.from({ length: 1500 }, (_, ord) => ({
    text: 'postal ' + ord,
    hash: digest(String(ord)),
    headingPath: 'one',
    tokens: 800,
  }));
  vi.spyOn(h.d.worker!, 'chunk').mockResolvedValue(chunks);
  const id = itemId.parse(
    (await h.s.addFolder({ agentId: h.agentId, grant: 'grant' }, caller)).value.id,
  );
  await h.drain();
  expect((await h.s.get({ id }, caller)).paused).toMatchObject({
    reason: 'confirm',
    tokens: 1200000,
  });
  expect(h.embed).not.toHaveBeenCalled();
  h.permit.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await h.s.resume(
    { id, confirmEstimate: true, estimateId: (await h.s.get({ id }, caller)).paused?.estimateId },
    caller,
  );
  await h.drain();
  expect((await h.s.get({ id }, caller)).paused?.reason).toBe('budget');
  expect(h.embed).toHaveBeenCalledTimes(1);
  await h.s.resume(
    { id, confirmEstimate: true, estimateId: (await h.s.get({ id }, caller)).paused?.estimateId },
    caller,
  );
  await h.drain();
  expect((await h.s.get({ id }, caller)).status).toBe('indexed');
  expect(h.embed.mock.calls.flatMap(([x]) => x.texts)).toHaveLength(1500);
  expect(h.d.embeddings.vectorBytes(h.agentId).knowledge).toBe(1500 * 512);
});
it('L13 AC 20: a budget retry cannot approve a new source with the same estimate', async () => {
  const h = setup();
  await h.model();
  const path = join(h.t.dir, 'picked');
  await mkdir(path);
  const file = join(path, 'note.txt');
  h.passageTokens.mockReturnValue(1_200_000);
  await writeFile(file, 'original');
  h.paths.redeem.mockReturnValue({ path, kind: 'directory' });
  vi.spyOn(h.d.worker!, 'chunk').mockResolvedValue([
    { text: 'same passage', hash: 'same', headingPath: 'title', tokens: 1_200_000 },
  ]);
  const id = itemId.parse(
    (await h.s.addFolder({ agentId: h.agentId, grant: 'grant' }, caller)).value.id,
  );
  await h.drain();
  const first = (await h.s.get({ id }, caller)).paused;
  h.permit.mockResolvedValueOnce(false);
  await h.s.resume({ id, confirmEstimate: true, estimateId: first?.estimateId }, caller);
  await h.drain();
  expect((await h.s.get({ id }, caller)).paused?.reason).toBe('budget');
  await writeFile(file, 'changed');
  await h.s.resume(
    { id, confirmEstimate: true, estimateId: (await h.s.get({ id }, caller)).paused?.estimateId },
    caller,
  );
  await h.drain();
  expect(h.embed).not.toHaveBeenCalled();
  const current = (await h.s.get({ id }, caller)).paused;
  expect(current?.reason).toBe('confirm');
  expect(current?.estimateId).not.toBe(first?.estimateId);
});
it('L09 AC 74, L13 AC 26: Guardrails marks from an earlier write force send approval until locally cleared', async () => {
  const t = migratedTestDb(),
    run = seedToolRun(t),
    h = harness(t, run, end);
  const { agentId, sessionId, runId } = run;
  const facts: RunPolicyFacts = {
    agentId,
    sessionId,
    runId,
    rootRunId: runId,
    unattended: false,
    principal: caller.principal,
    instructionSource: 'owner',
    conversationMode: 'ask',
    agentMode: 'full-access',
    agentMacValid: true,
    delegationCap: null,
    originModeCap: null,
    runtime: 'native',
    hostId: null,
    flags: { send: true, spend: true, delete: true, publish: true },
    restrictToOutputDir: true,
    outputDir: t.dir,
    extraDirs: [],
    worktree: null,
    repoRoot: null,
    tempDir: null,
  };
  const policy = createGuardrailsPolicy({
    ...t,
    events: h.d.events,
    redactor: createRedactor(),
    covered: {
      unlocked: () => true,
      prepare: async () => ({}),
      sign: () => 'test',
      verify: () => true,
      apply: vi.fn(),
      revoke: vi.fn(),
    },
    env: {
      killEngaged: () => false,
      integrityCapped: () => false,
      storageFull: () => false,
      sandbox: () => ({
        required: true,
        active: true,
        allowUnsandboxed: false,
        acknowledged: false,
      }),
    },
    machine: { home: t.dir, caseInsensitive: false, denylist: () => [], vaultUnlocked: () => true },
    runs: { forRun: () => facts, forSession: () => facts, agentRuntime: () => 'native' },
    tools: { lookup: () => ({ classes: ['send'], dynamicClasses: false }) },
    shellTarget: 'posix',
    auditRetentionDays: () => 90,
  });
  const taint = policy.taint;
  const k = createKnowledge({ ...h.d, taint });
  end.push(k.close);
  const root = join(t.dir, 'picked'),
    path = join(root, 'notes.md'),
    text = 'postal vocabulary';
  await mkdir(root);
  await writeFile(path, text);
  h.paths.redeem.mockReturnValue({ path: root, kind: 'directory' });
  const id = itemId.parse(
    (await k.service.addFolder({ agentId, grant: 'grant' }, caller)).value.id,
  );
  await h.drain();
  t.db.write((tx) => {
    taint.raise(sessionId, 'tainted', 'web_fetch', tx);
    taint.markFile({ path, hostId: null, sha256: digest(text), sessionId, runId }, tx);
  });
  t.db.write((tx) => taint.clear(sessionId, tx));
  await k.service.syncNow({ id }, caller);
  await h.drain();
  await k.retrieve(h.query);
  expect(taint.state(sessionId)).toBe('tainted');
  const decision = policy.guardrails.decide({
    agentId,
    sessionId,
    runId,
    stepId: t.ids.next('stp'),
    toolName: 'send',
    classes: ['send'],
    argsDigest: digest('send'),
    args: {},
  });
  expect(decision.decision).toBe('ask');
  expect(decision.reasonCodes).toContain('tainted_sensitive');
  taint.clearFileTaint(path, null, 'local-desktop');
  t.db.write((tx) => taint.clear(sessionId, tx));
  await k.service.syncNow({ id }, caller);
  await h.drain();
  await k.retrieve(h.query);
  expect(taint.state(sessionId)).toBe('exposed');
});

it('L13 AC 24: a truncated replacement listing cannot mix new files with the old selection', async () => {
  const h = setup();
  h.acc.mode = 'native';
  h.acc.brand = 'google-drive';
  const id = await h.connect();
  h.acc.changes = async () => ({
    files: Array.from({ length: 2001 }, (_, n) => ({
      externalId: String(n),
      name: 'new',
      mime: 'text/plain',
    })),
    cursor: 'bad',
  });
  // A dialog that changes the picks starts from them (R5615).
  const accountId = h.acc.id;
  expect(await h.s.get({ id }, caller)).toMatchObject({
    accountId,
    selection: [{ externalId: 'first', name: 'One' }],
  });
  const selection = [{ externalId: 'other', name: 'Other' }];
  await h.s.updateSelection({ id, selection }, caller);
  expect(await h.s.get({ id }, caller)).toMatchObject({ accountId, selection });
  await h.drain();
  expect(
    h.t.db.conn.prepare('SELECT external_id FROM knowledge_docs WHERE item_id=?').pluck().all(id),
  ).toEqual(['first']);
  expect((await h.s.get({ id }, caller)).warnings).toContainEqual({ key: 'knowledge.sync_failed' });
});

it('L13 AC 19: selected private forge repositories use isolated authenticated Git reads and detach without anonymous retry', async () => {
  const h = setup();
  h.acc.mode = 'native';
  h.acc.brand = 'github';
  const accountId = idSchema('acc').parse(h.acc.id);
  const read = vi.fn<KnowledgeDeps['git']['read']>(async () => ({
    revision: 'a'.repeat(40),
    files: (async function* () {
      yield { name: 'notes.md', bytes: Buffer.from('Postal address book') };
      // L09 §5.2 step 18: never a document of the item.
      yield { name: 'certs/server.key', bytes: Buffer.from('fixture') };
    })(),
  }));
  h.d.git.read = read;
  const urls = ['https://github.com/owner/first.git', 'https://github.com/owner/second.git'];
  const { value } = await h.s.connect(
    {
      agentId: h.agentId,
      brand: 'github',
      accountId,
      selection: urls.map((externalId) => ({ name: 'Postal', externalId })),
    },
    caller,
  );
  const id = itemId.parse(value.id);
  await h.drain();
  expect(read.mock.calls.map(([input]) => input.source)).toEqual(
    urls.map((url) => ({ url, accountId })),
  );
  expect((await h.s.get({ id }, caller)).docs.items).toHaveLength(2);
  const { value: direct } = await h.s.addRepo(
    { agentId: h.agentId, source: { url: urls[0]!, accountId } },
    caller,
  );
  await h.drain();
  expect(read).toHaveBeenCalledTimes(3);
  h.change('removed');
  for (const item of [id, itemId.parse(direct.id)])
    await expect(h.s.syncNow({ id: item }, caller)).rejects.toMatchObject({
      code: 'integrations.not_connected',
    });
  expect(read).toHaveBeenCalledTimes(3);
});
