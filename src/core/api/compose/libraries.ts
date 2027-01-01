import { join } from 'node:path';
import { disabledSkillRevisions } from '../../agents';
import { resourceDirs } from '../../catalogue';
import * as archives from '../../storage';
import { createSkills, type SkillsDeps, type SkillsModule } from '../../skills';
import { resolveZone } from '../../usage';
import { o200kCount } from '../../context';
import type { EngineRuns } from '../../engine';
import { workerEntry, KodaError } from '../../kernel';
import {
  createEmbeddings,
  createLocalInference,
  createMemory,
  type MemoryDeps,
} from '../../memory';
import type { WriteTx } from '../../db';
import type { ModelPolicy } from '../../model-policy';
import { modelDownloader, type GuardedFetch, type ProviderNet } from '../../provider-net';
import type { Storage } from '../../storage';
import { buildKnowledge } from './knowledge';
import type { Late } from './late';
import type { KnowledgeIntegrations } from './m5-knowledge';
import { requiredIntegrations } from './m5-grants';
import { buildRuntimeFiles } from './m6-runtime-files';
import type { RoleCalls } from './m6-role-call';
import type { RuntimeFilesDeps } from './m6-runtime-files-scope';
import type { mediaPolicy } from './media-policy';
import { cryptoRandom } from './runner-tools';
import type { Kernel } from './types';

interface Deps extends RuntimeFilesDeps {
  roleCalls?: () => RoleCalls;
  storage: Storage;
  policy: ModelPolicy;
  net: ProviderNet;
  models: ReturnType<typeof mediaPolicy>;
  guarded(): GuardedFetch;
  integrations?: KnowledgeIntegrations;
  required?: SkillsDeps['required'];
}

const ofMirror = (tx: WriteTx, messageId: string): boolean =>
  tx.conn
    .prepare(
      `select 1 from messages m join sessions s on s.id = m.session_id
        where m.id = ? and s.sync_state is not null`,
    )
    .get(messageId) !== undefined;

function memoryWriter(runs: Late<EngineRuns>): MemoryDeps['appendBlock'] {
  return (tx, { messageId, replacesApprovalId, ...entry }) => {
    // A message of a host changes only with the log of that host (L24b §5.16).
    if (ofMirror(tx, messageId)) return;
    const block = { type: 'memory' as const, ...entry };
    const writer = runs.get().writer;
    const prior = replacesApprovalId ?? (entry.status === 'pending' ? undefined : entry.approvalId);
    if (!prior) {
      if (block.status !== 'rejected') writer.appendIn(tx, messageId, block);
      return;
    }
    // A decision may arrive after an edit or a restart. Only the referenced proposal owns the card.
    const priorCard = tx.conn
      .prepare<[string, string, string], { idx: number; text: string }>(
        `SELECT b.key idx,b.value->>'text' text FROM messages m
      JOIN conversations c ON c.id=m.conversation_id, json_each(m.blocks) b
      WHERE m.id=? AND m.status NOT IN ('deleted','superseded') AND c.deleted_at IS NULL
      AND b.value->>'type'='memory' AND b.value->>'memoryId'=?
      AND b.value->>'approvalId'=? AND b.value->>'status'='pending'`,
      )
      .get(messageId, entry.memoryId, prior);
    if (!priorCard) return;
    // An obsolete or removed entry cannot supply the text that the person saw.
    const next = block.status === 'rejected' ? { ...block, text: priorCard.text } : block;
    writer.updateIn(tx, messageId, priorCard.idx, next, 'memory.approval');
  };
}

export function buildLibraries(k: Kernel, d: Deps) {
  const { db, feed, events, domainBus, clock, ids, meta, settings, logger } = k;
  const { storage, m3, models } = d;
  const common = {
    db,
    feed,
    events,
    domainBus,
    clock,
    ids,
    meta,
    settings,
    quota: storage.accounting,
    estimateTokens: o200kCount,
  };
  const cacheDir = join(d.content.resources.dataDir, 'cache', 'models');
  const embeddings = createEmbeddings({
    ...common,
    logger,
    cacheDir,
    readers: k.readers,
    provider: models.embeddings,
    providerLock: {
      held: (id) => d.secrets.vault.state() !== 'unlocked' && models.usesVault(id),
      onUnlocked: (fn) =>
        d.secrets.vault.onUnlocked(() => {
          fn();
          if (!k.config.safeMode) storage.runner.poke();
        }),
    },
    vectorEnabled: db.vector,
    local: createLocalInference({
      clock,
      dbFile: k.opened.layout.db,
      cacheDir,
      workerUrl: workerEntry(
        import.meta.url,
        '../../../../out/test-readers/embedder-worker.mjs',
        'embedder-worker.js',
      ),
    }),
    async download(url, bytes, signal) {
      if (__KODA_TEST_HOOKS__ && k.ports.network?.testProviderBase)
        throw new KodaError('embedding.download_failed');
      return modelDownloader(d.guarded())(url, bytes, signal);
    },
  });
  const memory = createMemory({
    ...common,
    embeddings,
    logger,
    random: cryptoRandom,
    dayOf: m3.safety.budgets.dayOf,
    approvals: m3.safety.approvals,
    taint: m3.guardrails.policy.taint,
    redactor: d.secrets.redactor,
    policy: d.policy,
    net: d.net,
    ...(d.roleCalls ? { roleCalls: d.roleCalls } : {}),
    permit: (id, agent, tokens, role) =>
      role.runtime === 'native'
        ? models.permit(id, agent, tokens)
        : (d.roleCalls?.().permit(id, agent, tokens) ?? Promise.resolve(false)),
    appendBlock: memoryWriter(d.runs),
  });
  const files = {
    paths: d.secrets.paths,
    ...(k.ports.hostBridge ? { bridge: k.ports.hostBridge } : {}),
    verifySource: d.content.files.verifySource,
    redact: (text: string) => d.secrets.redactor.redact(text).text,
  };
  const runtimeFiles = buildRuntimeFiles(k, d, (): SkillsModule => skills);
  const skills = createSkills({
    cli: runtimeFiles.cli,
    ...files,
    db,
    clock,
    feed,
    ids,
    events,
    domainBus,
    logger,
    required: d.required ?? requiredIntegrations(),
    reviseDisabledSkills: disabledSkillRevisions(k),
    archives,
    dataDir: d.content.resources.dataDir,
    blobs: storage.blobs,
    claims: d.content.uploads.claims,
    approvals: m3.safety.approvals,
    timezone() {
      const value = settings.get('timezone');
      return resolveZone(typeof value === 'string' ? value : 'auto', clock.zone());
    },
    resourcesDirs: k.ports.resourcesDir ? [k.ports.resourcesDir] : resourceDirs(import.meta.url),
  });
  const { knowledge, pathsHeldOpen } = buildKnowledge(k, d, embeddings);
  let stopping: Promise<void> | undefined;
  return {
    memory,
    embeddings,
    skills,
    runtimeFiles,
    files,
    knowledge,
    pathsHeldOpen,
    services: { memory: memory.service, skills: skills.service, knowledge: knowledge.service },
    resources: { memory, skills, knowledge },
    finishRun(id: string) {
      memory.finishRun(id);
      knowledge.finishRun(id);
    },
    resolveApproval(...args: Parameters<typeof memory.resolveApproval>) {
      skills.resolveApproval(...args);
      return memory.resolveApproval(...args);
    },
    async recover() {
      if (k.config.safeMode) return;
      await runtimeFiles.start();
      await skills.boot();
      await embeddings.start();
    },
    start() {
      knowledge.start();
      memory.start();
    },
    close() {
      return (stopping ??= Promise.all([
        memory.close(),
        runtimeFiles.close().finally(() => skills.close()),
        knowledge.close(),
      ])
        .then(() => undefined)
        .finally(() => embeddings.close()));
    },
  };
}
