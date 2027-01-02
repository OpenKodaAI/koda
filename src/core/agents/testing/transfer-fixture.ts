import { idSchema } from '@koda/contracts/schemas/ids';
import { ImportReviewSchema } from '@koda/contracts/entities/agent-import';
import { createUploads, createMediaWorker } from '../../uploads';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createKernelMeta, MIGRATIONS } from '../../db';
import { createEngineRuns, createHistoryImporter } from '../../engine';
import { createDomainBus, KodaError, seededRandom } from '../../kernel';
import { createEmbeddings, createMemory } from '../../memory';
import { createSkills, renderSkill, sanitizeImportFile, skillDirectories } from '../../skills';
import * as archives from '../../storage';
import { createAgents } from '../agents';
import { disabledSkillRevisions } from '../context';
import type { AgentKnowledge } from '../ports';
import { agentsHarness, LOCAL, memoryGrants, PROVIDER, validForm } from '../testing';

const unexpected = (): never => {
  throw new Error('unexpected external effect');
};
const token = (value: string) =>
  createHash('sha256').update(value).digest('base64url').slice(0, 22);
const approvals = { raise: unexpected, supersedeProposal: unexpected };

export function transferFixture(bridge: archives.StorageBridge) {
  const grants = memoryGrants();
  const h = agentsHarness({ grants });
  const meta = createKernelMeta(h);
  h.db.write((tx) => meta.set(tx, 'instance.id', h.ids.ulid()));
  const domainBus = createDomainBus(),
    random = seededRandom(2);
  const deps = { ...h.deps, meta, domainBus, random };
  const handles = new Map<string, { kind: 'directory' | 'file'; path: string }>();
  function grant(path: string, kind: 'directory' | 'file' = 'directory') {
    const key = token(h.ids.ulid());
    handles.set(key, { kind, path });
    return key;
  }
  const paths: archives.PathGrants = {
    redeem(key, client) {
      const handle = handles.get(key);
      if (!handle || client !== LOCAL.clientId) throw new KodaError('path.grant_invalid');
      handles.delete(key);
      return handle;
    },
  };
  const storage = archives.createStorage({
    ...deps,
    appVersion: 'test',
    migrations: MIGRATIONS,
    randomToken: () => token(h.ids.ulid()),
    paths,
    bridge,
    restart: { request: unexpected },
    osTmpDir: h.home,
    freeDiskBytes: () => undefined,
    settings: { workspaceFolder: async () => h.home, backupAuto: () => false, backupKeep: () => 1 },
  });
  const { blobs, accounting: quota } = storage;
  const embeddings = createEmbeddings({
    ...deps,
    quota,
    settings: h.settings,
    cacheDir: join(h.dataDir, 'cache'),
    estimateTokens: () => 4,
    vectorEnabled: false,
    download: unexpected,
    local: { embed: unexpected, ocr: unexpected, close: async () => {} },
    provider: {
      embed: unexpected,
      profile: unexpected,
      permit: unexpected,
      countPassage: unexpected,
      estimateCost: unexpected,
    },
  });
  const memory = createMemory({
    ...deps,
    settings: h.settings,
    quota,
    embeddings,
    estimateTokens: () => 4,
    dayOf: () => '2026-01-01',
    approvals,
    taint: { state: () => 'clean', raise: unexpected },
    redactor: { containsSecret: () => false },
    appendBlock: unexpected,
    policy: { resolveRole: () => null },
    net: { oneShot: unexpected },
    permit: unexpected,
  });
  const uploads = createUploads({
    ...deps,
    blobs,
    quota,
    paths,
    visibility: {
      agent: () => true,
      conversation: () => true,
      skill: () => true,
      template: () => true,
    },
    provider: {
      paths: unexpected,
      isReachable: unexpected,
      transcribers: unexpected,
      transcribe: unexpected,
      speak: unexpected,
    },
    dictation: {
      speech: {
        status: unexpected,
        ready: unexpected,
        transcribe: unexpected,
        download: unexpected,
        remove: unexpected,
      },
      choice: unexpected,
      language: unexpected,
      microphone: unexpected,
    },
    truncate: unexpected,
    appendTranscript: unexpected,
    appendAudio: unexpected,
    untrusted: unexpected,
    settings: { profile: unexpected, changed: unexpected },
    withUploadDir: unexpected,
    openFile: unexpected,
    readZip: archives.readValidatedZip,
    media: createMediaWorker(h),
    mutex: archives.createKeyedMutex(),
  });
  const runs = createEngineRuns({
    attachments: uploads.attachments,
    ...deps,
    bootId: 'boot',
    bus: domainBus,
    readConversation: () => undefined,
    agents: { get: () => undefined, find: () => undefined },
    killSwitch: { isEngaged: () => false },
    taint: { seed: unexpected },
    limits: { maxConcurrentRuns: () => 4 },
    settings: { globalLimit: () => 3, autoResume: () => 'safe' },
  });
  const taints: string[] = [];
  const history = createHistoryImporter(runs.ctx, {
    raise(id, _level, reason, tx) {
      if (reason !== 'import') unexpected();
      tx.afterCommit(() => taints.push(id));
    },
  });
  const redact = (text: string) => text.replaceAll('synthetic-marker', '[redacted]');
  const verifySource = (path: string) => {
    if (path.endsWith('blocked.txt')) throw new KodaError('guardrail.denied');
  };
  const skills = createSkills({
    ...deps,
    archives,
    blobs,
    approvals,
    verifySource,
    redact,
    reviseDisabledSkills: disabledSkillRevisions(deps),
    required: () => ({ granted: false, connected: false }),
    resourcesDirs: [],
    timezone: () => h.clock.zone(),
    claims: { inspect: unexpected, claim: unexpected },
  });
  const knowledge: AgentKnowledge = {
    prepare: unexpected,
    copyItems: unexpected,
    deleteForAgent: unexpected,
    importFile: unexpected,
    importLink: unexpected,
  };
  const agents = createAgents({
    ...deps,
    skills: skills.agents,
    memory,
    knowledge,
    accounting: quota,
  });
  const start = () =>
    agents.attachTransfer({
      history,
      skills,
      archives,
      blobs,
      accounting: quota,
      domainBus,
      renderSkill,
      skillDirectories,
      sanitizeImportFile,
      verifySource,
      bridge,
      paths,
      redact,
      resolveModel: (slug) =>
        slug === 'writer' ? { providerId: PROVIDER, modelId: PROVIDER + ':writer' } : null,
    });
  const transfer = start();
  const add = storage.installAgentImport(transfer);
  function folder(doc: unknown = source(), files: Record<string, string> = {}) {
    const dir = join(h.home, h.ids.ulid() + '.koda-agent');
    mkdirSync(dir);
    writeFileSync(join(dir, 'agent.json'), JSON.stringify(doc));
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    return dir;
  }
  const api = transfer.service;
  const stage = async (dir: string) =>
    ImportReviewSchema.parse((await api.importStage({ grant: grant(dir) }, LOCAL)).value);
  return {
    ...h,
    domainBus,
    api,
    blobs,
    grants,
    uploads,
    grant,
    storage,
    agents,
    memory,
    knowledge,
    runs,
    taints,
    skills,
    transfer,
    start,
    add,
    folder,
    stage,
    async close() {
      transfer.close();
      storage.stop();
      await storage.runner.stop();
      await uploads.close();
      await skills.close();
      await memory.close();
      await embeddings.close();
      h.close();
    },
  };
}

export function source() {
  const { name, role, description, mascot, instructions } = validForm();
  return {
    kodaAgent: 1,
    exportedAt: '2026-01-01T00:00:00Z',
    agent: {
      identity: { name, role, description },
      mascot,
      instructions,
      brain: { modelId: 'writer', effort: 'high', temperature: 0.5, maxOutputTokens: 1024 },
    },
  };
}

export function accept(importId: string, name = 'Imported') {
  return {
    importId: idSchema('imp').parse(importId),
    name,
    acceptSkills: [] as string[],
    trustScripts: [] as string[],
    acceptMemory: 'none' as const,
    pinMemory: [] as string[],
  };
}
