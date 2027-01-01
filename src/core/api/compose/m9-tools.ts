import {
  createComputerTools,
  createPageMemories,
  createTakeoverView,
  createVaultFill,
  takenPagesHere,
  type TakeoverView,
  type ComputerActor,
  type ComputerToolDeps,
  type AddressOf,
  type MaskOf,
  type PageMemories,
  type SessionService,
  type VaultEntry,
  type VaultFill,
} from '../../computer';
import { SETTINGS_REGISTRY } from '@koda/contracts/settings';
import type { ArtifactsModule } from '../../artifacts';
import { KodaError } from '../../kernel';
import type { SecretRedactor, SecretStore } from '../../secrets';
import type { Storage } from '../../storage';
import { bindToolImage, htmlToMarkdown, type AnyToolSpec, type ToolsModule } from '../../tools';
import { MODEL_IMAGE_BYTES, type MediaWorker } from '../../uploads';
import type { M3Area } from './m3';
import type { BrowserArea } from './m9-browser';
import type { SessionsArea } from './m9-sessions';
import type { HostComputers } from './m10-computer-there';
import { takeoverService, type TakeoverService } from './m9-takeover';
import { createDownloadSink, createUploadFiles } from './m9-tool-files';
import type { Kernel } from './types';

/** The largest file of L14 that keeps its versions, for a download and for an upload. */
const MAX_FILE_BYTES = 50_000_000;
/** A window needs a moment to draw after a click. */
const SETTLE_MS = 500;

/** What has to exist before the sessions, because they ask it which fields a picture covers. */
/** As much of an address as `browser_tabs` says. */
const ADDRESS_CHARS = 2_000;

export interface ComputerMemory {
  memories: PageMemories;
  maskOf: MaskOf;
  addressOf: AddressOf;
  vault: VaultFill;
}

/** What a fill reads of an entry of this vault, with its "Allow on hosts" (L03 §5.3). */
export function vaultEntries({ db }: Pick<Kernel, 'db'>) {
  const entry = db.conn.prepare<
    [string],
    { kind: string; label: string; origins: string | null; agent: string | null; hosts: number }
  >(
    `SELECT kind, label, allowed_origins AS origins, requested_by_agent AS agent,
            allow_on_hosts AS hosts FROM secrets WHERE id = ?`,
  );
  return (ref: string): (VaultEntry & { allowOnHosts: boolean }) | undefined => {
    const row = entry.get(ref.slice('secret://'.length));
    if (!row) return undefined;
    const allowedOrigins = row.origins === null ? null : (JSON.parse(row.origins) as string[]);
    const { kind, label, agent: requestedByAgent } = row;
    return { kind, label, allowedOrigins, requestedByAgent, allowOnHosts: row.hosts === 1 };
  };
}

export function buildComputerMemory(
  k: Kernel,
  deps: {
    redactor: SecretRedactor;
    store: Pick<SecretStore, 'resolve'>;
    /** The Core of a host has no vault. It asks its desktop for each value (L23 §5.11). */
    vault?: VaultFill | undefined;
  },
): ComputerMemory {
  const { redactor, store } = deps;
  const vault =
    deps.vault ?? createVaultFill({ clock: k.clock, store, redactor, entry: vaultEntries(k) });
  const memories = createPageMemories((scopeId) => {
    deps.redactor.release(scopeId);
    vault.forget(scopeId);
  });
  const addressOf: AddressOf = (page) => {
    const url = page.url();
    if (!/^https?:/i.test(url)) return undefined;
    // The same two steps as the text of `browser_tabs`. The cut is last, so it parts no secret.
    return deps.redactor.redact(memories.of(page).scrub(url)).text.slice(0, ADDRESS_CHARS);
  };
  return { memories, maskOf: memories.maskOf, addressOf, vault };
}

export interface ToolsAreaDeps {
  memory: ComputerMemory;
  m3: Pick<M3Area, 'guardrails'> & { tools: Pick<ToolsModule, 'registerComputer'> };
  redactor: SecretRedactor;
  storage: Pick<Storage, 'blobs'>;
  content: {
    artifacts: Pick<ArtifactsModule, 'create' | 'blockSource'>;
    agents: { output(agentId: string): string | undefined };
    resources: { media: Pick<MediaWorker, 'image'> };
    readBlob(id: string, limit: number): Promise<Uint8Array>;
  };
  browser: Pick<BrowserArea, 'engine' | 'status'>;
  computer: Pick<SessionsArea, 'facts' | 'queue'> & { sessions: SessionService };
  /** The sessions of hosts that this desktop has a copy of. */
  there?: Pick<HostComputers, 'has' | 'pages' | 'done'> | undefined;
  /** On a host, where some tools ask the desktop (L23 §5.11). */
  ofHost?: ((spec: AnyToolSpec) => AnyToolSpec) | undefined;
  /** This Core has a screen that it can use, or this host has one. */
  screen(hostId: string | null): boolean;
}

export interface ComputerToolsArea {
  view: TakeoverView;
  services: { takeover: TakeoverService };
  close(): void;
}

const NO_ANSWER = new Set(['deny', 'skip', 'stop']);

/** The tools of a page and of the screen, and the page while the person has it (L23 §3.2, §5.8). */
export function buildComputerTools(k: Kernel, deps: ToolsAreaDeps): ComputerToolsArea {
  const { memory, browser, computer, content, redactor } = deps;
  const { sessions, facts, queue } = computer;
  const { taint } = deps.m3.guardrails.policy;
  const files = {
    artifacts: content.artifacts,
    outputDir: (agentId: string) => content.agents.output(agentId),
    readBlob: content.readBlob,
    taint,
  };
  const on = (key: 'computer.browser.enabled' | 'computer.desktop.enabled') => {
    const entry = SETTINGS_REGISTRY[key];
    const stored = entry.schema.safeParse(k.settings.get(key));
    if (stored.success) return stored.data;
    return 'value' in entry.default && entry.default.value;
  };
  const runRow = k.db.conn.prepare<
    [string],
    Omit<ComputerActor, 'unattended'> & { unattended: number }
  >(
    `SELECT id AS runId, session_id AS sessionId, conversation_id AS conversationId,
            agent_id AS agentId, host_id AS hostId, unattended FROM runs WHERE id = ?`,
  );
  const granted = k.db.conn
    .prepare<[string], number>(
      `SELECT 1 FROM approvals WHERE step_id = ? AND state = 'answered' AND session_grant = 1`,
    )
    .pluck();

  const toolDeps: ComputerToolDeps = {
    clock: k.clock,
    logger: k.logger.child({ module: 'computer-tools' }),
    platform: k.ports.runtime.platform as NodeJS.Platform,
    sessions,
    facts,
    queue,
    pages: browser.engine.pages,
    vault: memory.vault,
    redactor,
    downloads: createDownloadSink(k, files),
    uploads: createUploadFiles(k, files),
    actorOf(runId) {
      const row = runRow.get(runId);
      if (!row) throw new KodaError('computer.ended');
      return { ...row, unattended: row.unattended === 1 };
    },
    async showPicture(ctx, { bytes, mime, widthPx, heightPx }) {
      let picture = { data: bytes, mime: mime as string };
      if (bytes.length > MODEL_IMAGE_BYTES || mime === 'image/webp') {
        const smaller = await content.resources.media.image(bytes, 'model-image', ctx.signal);
        // A coordinate of the model is a pixel of this picture, so its size cannot change.
        if (smaller.width !== widthPx || smaller.height !== heightPx)
          throw new KodaError('computer.capture_timeout');
        picture = smaller;
      }
      await bindToolImage({ blobs: deps.storage.blobs }, ctx, picture as never);
    },
    markdown: htmlToMarkdown,
    sessionAnswer: (stepId) => granted.get(stepId) === 1,
    enabled(kind, runId) {
      if (kind === 'desktop') {
        const hostId = runId === undefined ? null : (runRow.get(runId)?.hostId ?? null);
        return on('computer.desktop.enabled') && deps.screen(hostId);
      }
      const { engineInstalled, installable, channels } = browser.status();
      return (
        on('computer.browser.enabled') && (engineInstalled || installable || channels.length > 0)
      );
    },
    headless: (runId) => browser.engine.pages.headless(runId),
    settleMs: SETTLE_MS,
    maxFileBytes: MAX_FILE_BYTES,
  };
  const tools = createComputerTools(toolDeps, memory.memories);
  const { ofHost = (spec) => spec } = deps;
  deps.m3.tools.registerComputer(tools.specs.map(ofHost));

  const answers = k.db.conn.prepare<
    [number],
    { rowid: number; runId: string; stepId: string; answer: string }
  >(
    `SELECT rowid, run_id AS runId, step_id AS stepId, answer FROM approvals
      WHERE state = 'answered' AND step_id IS NOT NULL AND answered_at >= ?`,
  );
  let since = k.clock.now();
  let seen = new Set<string>();
  // The answer of the person to a call that L09 held (L23 §2.3: the log keeps what was denied).
  const off = k.bus.on('feed.appended', () => {
    if (sessions.live().length === 0) return;
    k.db.whenIdle(() => {
      if (!k.db.conn.open) return;
      const now = k.clock.now();
      const found = answers.all(since);
      for (const { runId, stepId, answer } of found)
        if (!seen.has(stepId) && NO_ANSWER.has(answer)) tools.denied(runId, stepId);
      seen = new Set(found.map(({ stepId }) => stepId));
      since = now;
    });
  });
  const offEnded = sessions.machine.onEnded(({ actor }) => tools.forget(actor.runId));

  const { there } = deps;
  const here = takenPagesHere({
    ...{ clock: k.clock, machine: sessions.machine, pages: browser.engine.pages },
    questions: memory.memories.questions,
  });
  const pagesOf = (id: string) => (there?.has(id) ? there.pages : here);
  const view = createTakeoverView({
    clock: k.clock,
    logger: k.logger.child({ module: 'computer-takeover' }),
    pages: {
      session: (id) => pagesOf(id).session(id),
      page: (id, changed) => pagesOf(id).page(id, changed),
    },
  });
  return {
    view,
    services: {
      takeover: takeoverService(k, view, (id, principal) =>
        there?.has(id) ? there.done(id) : sessions.takeOverDone(id, principal),
      ),
    },
    close() {
      off();
      offEnded();
    },
  };
}
