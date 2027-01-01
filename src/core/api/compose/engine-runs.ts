import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { EffortLevelSchema } from '@koda/contracts/entities/common';
import type { SkillsModule } from '../../skills';
import { isSkillCommand } from '../../context';
import type { Agents } from '../../agents';
import type { WriteTx } from '../../db';
import {
  createEngineRuns,
  localRewindFiles,
  type ConversationsModule,
  type ChannelsDeps,
  type EngineRuns,
  type EngineRunsDeps,
  type MessageIndex,
  type ModelCheck,
  type RunAgent,
  type TaintSeed,
} from '../../engine';
import type { SettingsService } from '../../settings';
import type { Attachments } from '../../uploads';
import type { Storage } from '../../storage';
import type { SessionsFacade } from '../routes/sessions';
import { machineDenylist } from './guardrails';
import type { Kernel } from './types';

/** Default `provider_connections.max_concurrent_runs` when a row has none (L06 §5.4). */
const DEFAULT_CONNECTION_LIMIT = 4;
const DEFAULT_GLOBAL_LIMIT = 6;

/**
 * Step 8 of the M3 breakdown §2.5 (package S): sessions, runs, the log, the scheduler and the
 * session streams over the agents directory, the settings' `runs.globalLimit` and the provider
 * connections' `max_concurrent_runs`, with A's kill switch, G's taint seed and X's size check.
 */
export function buildEngineRuns(
  k: Kernel,
  deps: {
    agents: Agents;
    skills: SkillsModule['commands'];
    attachments: Attachments;
    citations: NonNullable<EngineRunsDeps['citations']>;
    onFinished(runId: string): void;
    /** M10 (L24b §5.14, §5.15): the runs that live on a host, or on this one. */
    link?: Pick<
      EngineRunsDeps,
      'hosts' | 'mirrorFiles' | 'mirrorArtifacts' | 'onQueued' | 'onLogged'
    >;
    onCancelled(runId: string, tx: WriteTx): void;
    engine: ConversationsModule;
    settings: SettingsService;
    modelCheck: ModelCheck | undefined;
    /** A's kill switch (L09 §5.16), late: the safety area is composed after S's tables exist. */
    killSwitch: { isEngaged(): boolean };
    /** G's taint store (L09 §4.3, R56): a fork copies the source session's taint. */
    taint: TaintSeed;
    /** X's `sessions.send` size check (L07 AC 26). */
    messageFits: (text: string, agent: RunAgent) => void;
    /** L25's message index for `messages.search` (S2), read late: search is built after S. */
    messageIndex?: MessageIndex;
    /** L02 blobs: the preimages a rewind restores (S2). */
    storage?: Storage;
    hostFiles?: EngineRunsDeps['hostFiles'];
    /** L19: settings, model policy and automations behind channels and workers. */
    channels?: ChannelsDeps;
  },
): { runs: EngineRuns; facade: SessionsFacade } {
  const agentRow = k.db.conn.prepare('select task_limit, effort from agents where id = ?');
  const nameRow = k.db.conn.prepare(
    "select id from agents where name_key = ? and state not in ('archived', 'deleting')",
  );
  const connectionRow = k.db.conn
    .prepare('select max_concurrent_runs from provider_connections where id = ?')
    .pluck();
  const hostRow = k.db.conn.prepare('select concurrency from hosts where id = ?').pluck();
  const agent = (id: string): RunAgent | undefined => {
    const ref = deps.agents.directory.get(id);
    if (!ref) return undefined;
    const row = agentRow.get(id) as { task_limit: number; effort: string } | undefined;
    return {
      id: ref.id,
      name: ref.name,
      state: ref.state,
      taskLimit: row?.task_limit ?? 2,
      providerConnectionId: ref.providerId,
      modelId: ref.modelId,
      effort: EffortLevelSchema.safeParse(row?.effort).data ?? 'medium',
      permissionMode: ref.permissionMode,
    };
  };
  let globalLimit: number = DEFAULT_GLOBAL_LIMIT;
  const loadLimit = () =>
    void deps.settings.settings.get('runs.globalLimit').then(
      (value) => {
        globalLimit = value;
      },
      () => undefined,
    );
  loadLimit();
  deps.settings.settings.subscribe((change) => {
    if (change.key === 'runs.globalLimit') loadLimit();
  });
  const exportsDir = join(k.opened.layout.root, 'exports');
  const runs = createEngineRuns({
    db: k.db,
    attachments: deps.attachments,
    feed: k.feed,
    events: k.events,
    clock: k.clock,
    ids: k.ids,
    logger: k.logger,
    bus: { emit: (name, payload) => k.bus.emit(name, payload) },
    bootId: k.facts.bootId,
    agents: {
      get: agent,
      find(handle) {
        const id = nameRow.pluck().get(handle.toLowerCase()) as string | undefined;
        return id ? agent(id) : undefined;
      },
    },
    killSwitch: deps.killSwitch,
    citations: deps.citations,
    ...deps.link,
    // The one of the link is called by it.
    onFinished: deps.onFinished,
    onCancelled: deps.onCancelled,
    taint: deps.taint,
    messageFits: deps.messageFits,
    invocable(agentId, name) {
      if (!isSkillCommand(name)) return;
      return deps.skills(agentId).find((skill) => skill.name === name);
    },
    ...(deps.messageIndex ? { messageIndex: deps.messageIndex } : {}),
    limits: {
      maxConcurrentRuns: (id) =>
        (connectionRow.get(id) as number | null | undefined) ?? DEFAULT_CONNECTION_LIMIT,
      maxOnHost: (id) => (hostRow.get(id) as number | undefined) ?? 1,
    },
    settings: {
      globalLimit: () => globalLimit,
      autoResume: () => (k.settings.get('runs.autoResume') === 'off' ? 'off' : 'safe'),
    },
    exportTarget: {
      async write(fileName, content) {
        await mkdir(exportsDir, { recursive: true, mode: 0o700 });
        const path = join(exportsDir, fileName);
        await writeFile(path, content, { mode: 0o600 });
        return path;
      },
    },
    ...(deps.channels ? { channels: deps.channels } : {}),
    ...(deps.modelCheck ? { models: deps.modelCheck } : {}),
    ...(deps.storage ? { rewindFiles: rewindFilesOf(k, deps.storage) } : {}),
    ...(deps.hostFiles ? { hostFiles: deps.hostFiles } : {}),
    readConversation: (id) => deps.engine.service.get(id),
  });
  deps.engine.attachRuns(runs.conversationRuns);
  return { runs, facade: runs.service };
}

/**
 * S2 (L06 §5.13): preimage restore through a `LocalWorkspace` per path (G's machine denylist,
 * `.git` refused, handle re-checks), the run's created files moved to `<data dir>/trash`, the
 * preimages read from L02's blob files (their content address is checked before any write).
 */
function rewindFilesOf(k: Kernel, storage: Storage) {
  return localRewindFiles({
    clock: k.clock,
    token: () => randomBytes(4).toString('hex'),
    trashDir: join(k.opened.layout.root, 'trash'),
    denylist: machineDenylist(k),
    caseInsensitive: process.platform !== 'linux',
    readBlob: blobReader(storage),
  });
}

/** The bytes of a stored preimage, or null when they are gone. */
export function blobReader({ blobs }: Pick<Storage, 'blobs'>) {
  return async (blobId: string): Promise<Uint8Array | null> => {
    if (!blobs.info(blobId)) return null;
    try {
      return await readFile(blobs.pathOf(blobId));
    } catch {
      return null;
    }
  };
}
