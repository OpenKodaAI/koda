import { runnerSearch, type ConnectedSearchPort } from './connected-search';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import {
  createMediaAllowlist,
  createSystemGuardedFetch,
  type SessionPorts,
} from '../../provider-net';
import type { Secrets } from '../../secrets';
import type { Storage } from '../../storage';
import {
  createBlockMedia,
  createLinkPreviews,
  renderBlockTool,
  requestSecretTool,
  webFetchTool,
  type AnyToolSpec,
  type LinkPreviews,
  type NativeToolSpec,
  type SessionEventSink,
  type ToolScope,
} from '../../tools';
import {
  allListeners,
  createLocalWorkspace,
  listeningSockets,
  rootsGuard,
  type StreamingSpawner,
  type Workspace,
} from '../../workspace';
import { DEFAULT_LISTEN, KodaError, ownPorts } from '../../kernel';
import type { TaintStore } from '../../guardrails';
import { visibleToolImages, sessionImage, type UploadResources } from '../../uploads';
import type { Kernel } from './types';

// Koda's own listeners (adv-m3 tools #4): the dev-attach default port, and every socket the Core
// and its parent (main) hold themselves — dev attach, the egress proxy, OAuth redirects.
export const kodaPorts = {
  async list(): Promise<number[]> {
    const own =
      process.platform === 'linux'
        ? await listeningSockets('/proc', [process.pid, process.ppid], { descendants: false })
        : [];
    // Named by the listeners themselves, because sockets are measured on Linux only (R5405).
    return [DEFAULT_LISTEN.port, ...ownPorts(), ...own.map((s) => s.port)];
  },
};

export function sessionBlobs(db: Pick<Kernel['db'], 'conn'>) {
  const tool = db.conn.prepare(
    `select 1 from (${visibleToolImages}) where blob_id=? and session_id=? and agent_id=? limit 1`,
  );
  return (blobId: string, sessionId: string, agentId?: string) =>
    sessionImage(db.conn, sessionId, blobId) ||
    (agentId !== undefined && !!tool.get(blobId, sessionId, agentId));
}

/**
 * U's web and secret tools in T's registry (M3 breakdown §2.5 step 9, package N2): `web_fetch`
 * and `render_block` through `net.guardedFetch` (L03 §5.11; its own transport, never the provider
 * funnel), `request_secret` over the vault's agent forms (refs only, L03 §5.4), and `web_search`.
 * `SessionPorts.forSession` is the listeners (address and port) held by the session's own running
 * shell jobs (and their children), the only loopback a `web-fetch` may reach, and `all` every
 * listener of the machine so a port shared with another process is refused. `kodaPorts` lists the
 * dev-attach port and every socket the Core and main hold themselves (adv-m3 tools #4).
 *
 * Prefer provider search. Only an admitted client declaration can reach the connected adapter.
 */
export function webTools(
  k: Kernel,
  deps: {
    connectedSearch?: ConnectedSearchPort;
    mediaWorker: UploadResources['media'];
    taint: Pick<TaintStore, 'state' | 'fileMarked'>;
    secrets: Pick<Secrets, 'agentForms'>;
    storage: Pick<Storage, 'blobs'>;
    events: SessionEventSink;
    spawner: StreamingSpawner;
    sandbox: Workspace['capabilities']['sandbox'];
    /** The scope of a running call, by step id (set by the adapter). */
    workspaces: Map<string, ToolScope>;
  },
): {
  guarded: ReturnType<typeof createSystemGuardedFetch>;
  sessionPorts: SessionPorts;
  previews: LinkPreviews;
  specs(adapt: <I, O>(spec: NativeToolSpec<I, O>) => AnyToolSpec): AnyToolSpec[];
} {
  const jobPids = k.db.conn
    .prepare(
      "select pid from shell_jobs where session_id = ? and status = 'running' and pid is not null",
    )
    .pluck();
  // A workspace with no roots: only `listListeningPorts` is used (it reads the process table).
  const probe = createLocalWorkspace({
    guard: rootsGuard({
      readRoots: [],
      writeRoots: [],
      denylist: [],
      caseInsensitive: process.platform !== 'linux',
    }),
    clock: k.clock,
    token: () => randomBytes(4).toString('hex'),
    trashDir: join(k.config.dataDir, 'trash'),
    sandbox: deps.sandbox,
    spawner: deps.spawner,
  });
  const linux = process.platform === 'linux';
  const sessionPorts: SessionPorts = {
    async forSession(sessionId) {
      const pids = jobPids.all(sessionId) as number[];
      if (pids.length === 0) return [];
      return probe.listeningSockets(pids);
    },
    all: () => (linux ? allListeners('/proc') : Promise.resolve([])),
  };
  const scopeOf = (stepId: string): ToolScope => {
    const scope = deps.workspaces.get(stepId);
    if (!scope) throw new KodaError('core.internal', { detail: 'no scope for the call' });
    return scope;
  };
  const network = k.ports.network ?? {};
  const allowlist = createMediaAllowlist(k.db);
  const guarded = createSystemGuardedFetch({
    clock: k.clock,
    proxy: network.proxy,
    resolver: network.resolver,
    testCa: network.testPreviewCa,
    sessionPorts,
    kodaPorts,
    mediaAllowlist: allowlist,
  });
  const media = createBlockMedia({
    guarded,
    allowlist,
    blobs: deps.storage.blobs,
    workspace: (ctx) => scopeOf(ctx.stepId).workspace,
    // Local sources resolve like `read_file` (working root, G's path step; adv-m3 tools #19).
    resolve: async (source, ctx) => (await scopeOf(ctx.stepId).resolvePath(source, 'read')).real,
    blobOfSession: sessionBlobs(k.db),
    fileMarked: (path, hash) => deps.taint.fileMarked(path, null, hash),
    artifact: async (id, ctx, limit) => {
      const owner = scopeOf(ctx.stepId).renderArtifact;
      if (!owner) throw new KodaError('tool.invalid_block');
      return owner.read(id, limit);
    },
  });
  const messageSession = k.db.conn.prepare('select session_id from messages where id = ?').pluck();
  const previews = createLinkPreviews({
    guarded,
    allowlist,
    media,
    canLoadImages(messageId) {
      const session = messageSession.get(messageId);
      return typeof session === 'string' && deps.taint.state(session) !== 'tainted';
    },
  });
  const agentExists = k.db.conn.prepare('select 1 from agents where id = ?').pluck();
  return {
    guarded,
    sessionPorts,
    previews,
    specs: (adapt) => [
      adapt(webFetchTool({ guarded, clock: k.clock, media: deps.mediaWorker })),
      runnerSearch(k.db, adapt, deps.connectedSearch),
      adapt(
        renderBlockTool({
          media,
          previews,
          agentExists: (id) => agentExists.get(id) !== undefined,
        }),
      ),
      adapt(requestSecretTool({ db: k.db, forms: deps.secrets.agentForms, events: deps.events })),
    ],
  };
}
