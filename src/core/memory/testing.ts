import { join } from 'node:path';
import { vi } from 'vitest';
import type { FakeClock } from '../kernel';
import { createSettingsRepository, createKernelMeta, createEventStore } from '../db';
import { createDomainBus, seededRandom, type Logger } from '../kernel';
import type { Id } from '@koda/contracts/ids';
import type { MemoryDeps } from './ports';
import { importNotes, createLibrary } from './library';
import { createApprovals } from '../guardrails';
import { resolveApproval } from './proposals';
import { agentWrites } from './writes';
import {
  createEmbeddings,
  type EmbeddingDeps,
  type EmbeddingProvider,
  type Embeddings,
  type Retrieval,
} from './index';
export const caller = { principal: 'local-desktop', clientId: 'test' } as const;
const vector = () => new Float32Array(128).fill(1);
export const respond: EmbeddingProvider['embed'] = async ({ texts }) => texts.map(vector);
type Fixture = Pick<EmbeddingDeps, 'db' | 'feed' | 'ids'> & {
  clock: FakeClock;
  dir: string;
  close(): void;
};
export function embeddingFixture(
  t: Fixture,
  agentId: string,
  end: (() => Promise<void>)[],
  extension: boolean,
) {
  const { conn } = t.db;

  const embed = vi.fn(respond);
  const permit = vi.fn(async () => true);
  const download = vi.fn(async (_url: string, n: number) => new Uint8Array(n));
  const profile = vi.fn(() => ({
    revision: '1',
    dimensions: 128,
    recallFloor: 0.35,
    vectorOnlyFloor: 0.5,
  }));
  const applyDelta = vi.fn();
  const deps: EmbeddingDeps = {
    ...t,
    domainBus: createDomainBus(),
    settings: createSettingsRepository(t),
    events: createEventStore(t),
    meta: createKernelMeta(t),
    local: { embed: vi.fn(), ocr: vi.fn(), close: vi.fn() },
    provider: {
      embed,
      profile,
      permit,
      countPassage: () => deps.estimateTokens,
      estimateCost: () => null,
    },
    quota: {
      ensureMeasured: vi.fn(async () => {}),
      assertQuota: vi.fn(),
      reserve: vi.fn(),
      reserveWorkspace: vi.fn(),
      applyDelta,
    },
    cacheDir: join(t.dir, 'cache'),
    download,
    estimateTokens: () => 3,
    vectorEnabled: extension,
  };
  let service: Embeddings = createEmbeddings(deps);
  end.push(async () => {
    await service.close();
    t.close();
  });
  const status = async () => service.service.embeddingStatus({}, caller);
  const set = (model = 'one', confirmEstimate = false) =>
    service.service.setEmbeddingModel(
      { kind: 'provider', providerId, model, confirmEstimate },
      caller,
    );
  const providerId = t.ids.next('prv');
  const none = () => service.service.setEmbeddingModel({ kind: 'none' }, caller);
  const input: Retrieval = {
    corpus: 'memory',
    agentId,
    mode: 'auto',
    query: 'pessoal',
    limit: 5,
    runId: t.ids.next('run'),
  };
  function memory(content = 'pessoal') {
    return t.db.write(() => {
      const key = t.ids.next('mem');
      return Number(
        conn
          .prepare(
            `INSERT INTO memories(id,scope,agent_id,kind,title,content,source,status,content_hash,created_at,updated_at)
 VALUES(?,'agent',?,'fact','title',?,'user','active',?,0,0)`,
          )
          .run(key, agentId, content, key.padEnd(64, '0')).lastInsertRowid,
      );
    });
  }
  const chunk = testChunk.bind(undefined, t, agentId);
  return {
    t,
    conn,
    agentId,
    get e() {
      return service;
    },
    embed,
    permit,
    download,
    profile,
    applyDelta,
    deps,
    status,
    set,
    none,
    providerId,
    input,
    memory,
    chunk,
    async restart() {
      await service.close();
      service = createEmbeddings(deps);
      await service.start();
      await service.idle();
    },
  };
}

export const note = { kind: 'fact', title: 'Postal', content: 'pessoal' } as const;
export function memoryFixture(
  t: Parameters<typeof embeddingFixture>[0],
  run: { agentId: Id<'agt'>; runId: Id<'run'>; sessionId: Id<'ses'> },
  clean: (() => Promise<void>)[],
) {
  const h = embeddingFixture(t, run.agentId, clean, true);
  const appendBlock = vi.fn();
  const d: MemoryDeps = {
    ...h.deps,
    logger: { warn: vi.fn() },
    embeddings: h.e,
    random: seededRandom(41),
    dayOf: (at) => new Date(at).toISOString().slice(0, 10),
    taint: { state: () => 'clean', raise: vi.fn() },
    redactor: { containsSecret: () => false },
    appendBlock,
    approvals: { raise: vi.fn(), supersedeProposal: vi.fn() },
    policy: { resolveRole: () => null },
    net: { oneShot: vi.fn() },
    permit: async () => true,
  };
  return {
    d,
    embeddingDeps: h.deps,
    appendBlock,
    embed: h.embed,
    local: h.deps.local,
    query: h.input,
    draft: importNotes.bind(null, d),
    balance: () =>
      h.applyDelta.mock.calls.reduce((sum, args) => sum + Number(args[2].memory ?? 0), 0),
  };
}

export function proposalFixture(
  t: Parameters<typeof memoryFixture>[0] & { logger: Logger },
  run: Parameters<typeof memoryFixture>[1],
  end: Parameters<typeof memoryFixture>[2],
) {
  const f = memoryFixture(t, run, end);
  const { d } = f;
  const approvals = createApprovals({
    ...d,
    logger: t.logger,
    runs: {
      facts: (id) => {
        const row = t.db.conn
          .prepare('SELECT conversation_id,unattended FROM runs WHERE id=?')
          .get(id) as { conversation_id: string; unattended: number };
        return {
          ...run,
          id,
          rootRunId: id,
          conversationId: row.conversation_id,
          unattended: !!row.unattended,
          runtime: 'native',
          status: 'running',
          holdReason: null,
        };
      },
      expired: vi.fn(),
      answered: vi.fn(),
      retried: vi.fn(),
      continuedWithout: vi.fn(),
    },
    calls: { info: vi.fn(), settle: vi.fn(), resolveUnknown: vi.fn(), decideAgain: vi.fn() },
    rules: { prepare: vi.fn() },
    vault: { unlocked: () => false },
    kill: { isEngaged: () => false },
    budgets: { extendRun: vi.fn() },
    log: { append: vi.fn() },
    onResolved: (tx, id) => resolveApproval(d, tx, id),
    limits: () => ({
      attendedMinutes: 1440,
      unattendedMinutes: 30,
      remoteCallMinutes: 5,
      unattendedWallMinutes: 15,
      identicalCalls: 3,
      repeatedCallResults: 2,
      consecutiveFailures: 5,
    }),
  });
  end.push(async () => approvals.stop());
  d.approvals = approvals;
  const writes = agentWrites(d),
    library = createLibrary(d);
  const messageId = t.ids.next('msg');
  const context = () => ({ runId: run.runId, messageId, callId: t.ids.ulid() });
  const remember = (
    patch: Partial<{
      kind: 'fact' | 'project';
      title: string;
      content: string;
      pin: boolean;
      scope: 'agent' | 'workspace';
    }> = {},
  ) => writes.remember({ ...note, ...patch }, context());
  const last = () =>
    approvals.get(
      String(
        t.db.conn.prepare('SELECT id FROM approvals ORDER BY rowid DESC LIMIT 1').pluck().get(),
      ),
    );
  const answer = async (answer: 'allow-once' | 'deny' | 'always-allow' = 'allow-once') => {
    return (await approvals.answer({ approvalId: last().id, answer }, caller.principal)).warning;
  };
  const get = async (id: string) => library.get({ id: id as `mem_${string}` }, caller);
  return {
    ...f,
    t,
    run,
    writes,
    library,
    messageId,
    context,
    remember,
    last,
    answer,
    get,
    approvals,
  };
}

export function testChunk(
  t: Pick<Fixture, 'ids' | 'db'>,
  agentId: string,
  tokens = 3,
  text = 'pessoal',
  headingPath = 'title',
  hash = 'hash',
) {
  return t.db.write(({ conn }) => {
    const item = t.ids.next('kno');
    conn
      .prepare(
        `INSERT INTO knowledge_items(id,agent_id,kind,origin,name,location,status,added_at,updated_at)
 VALUES(?,?,'file','upload','note','local','indexed',0,0)`,
      )
      .run(item, agentId);
    const doc = conn
      .prepare(
        `INSERT INTO knowledge_docs(item_id,external_id,title,mime,size_bytes,content_hash,markdown_hash,status) VALUES(?,'ext','note','text/plain',1,'ch','md','indexed')`,
      )
      .run(item);
    const seq = Number(
      conn
        .prepare(
          `INSERT INTO knowledge_chunks(doc_id,item_id,agent_id,ord,heading_path,text,tokens,chunk_hash) VALUES(?,?,?,0,?,?,?,?)`,
        )
        .run(doc.lastInsertRowid, item, agentId, headingPath, text, tokens, hash).lastInsertRowid,
    );
    return { item, seq };
  });
}
