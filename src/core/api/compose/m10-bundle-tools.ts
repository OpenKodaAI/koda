import { createHash } from 'node:crypto';
import type { BundleAccount, BundleMcpTool, RunBundleV1 } from '@koda/contracts/link/run-bundle';
import type { HostLending } from '../../integrations';
import { KodaError } from '../../kernel';
import { carryServer, carryTools } from '../../mcp';
import type { ToolDefinitionView } from '@koda/contracts/entities/tool';
import type { SecretRedactor } from '../../secrets';
import { canonicalJson, wrapUntrusted, type Registry } from '../../tools';
import { bundleAccounts } from './m10-bundle-accounts';
import { operations, policyTool, type DefinitionDeps, type Operation } from './m5-operations';
import type { Kernel } from './types';

/**
 * The MCP servers and integrations of a run on a host (L24b §5.20, L15 §5.15, L16 §5.11). A server
 * that the person put on this host starts there. An integration works there only when the token of
 * every account that the tool could use may leave this computer. All others are called here.
 */

type Tools = RunBundleV1['tools'];
type Refs = RunBundleV1['credentialRefs'];
export interface CarriedParts {
  definitions: DefinitionDeps;
  lending: HostLending;
}
export interface ToolsOfRun {
  runId: string;
  sessionId: string;
  agentId: string;
  hostId: string;
  worktreeId: string | null;
  profileId: string | undefined;
  tainted: boolean;
  isExternal: boolean;
  /** It does not exist yet, so its rights are those of its agent. */
  isNext: boolean;
}
export type CarriedTools = Pick<
  Tools,
  'names' | 'classes' | 'grants' | 'accounts' | 'mcpServers' | 'mcpTools' | 'env'
> & { credentialRefs: Refs };
/** What a person wrote in the settings of a host (L24b §5.5). */
export type HostEnv = readonly (
  { key: string; value: string } | { key: string; secretRef: string }
)[];

/** They need a page or a form of this computer. */
const STAYS: ReadonlySet<string> = new Set(['postgres:', 'vercel:set_env']);
type Ref = Refs[number]['ref'];
/** What a bundle has room for (`RunBundleV1`). */
const MOST = { servers: 64, tools: 1_000, definition: 262_144 };

export function bundleTools(
  k: Kernel,
  deps: {
    carried: CarriedParts;
    registry: Pick<Registry, 'discover' | 'list'>;
    redactor: Pick<SecretRedactor, 'redact'>;
    env(hostId: string): HostEnv;
    /** Has the pinned Node or uv on the host, when its person allowed it (L24b §5.34). */
    runtime(hostId: string, kind: 'node' | 'uv'): Promise<void>;
    grant(integrationId: string, agentId: string): Tools['grants'][number] | undefined;
  },
) {
  const { definitions: d } = deps.carried;
  const accounts = bundleAccounts(k, { lending: deps.carried.lending, redactor: deps.redactor });
  const linked = k.db.conn
    .prepare(
      `select a.id from integration_accounts a join integration_account_agents l on l.account_id = a.id
        where a.integration_id = ? and l.agent_id = ? and a.status = 'connected'
        order by a.is_default desc, a.connected_at, a.id`,
    )
    .pluck();

  /**
   * The words that a model on this desktop would read. The name of the envelope is worked out from
   * them: an install is made again at each link, and another name would be another install (R5138).
   */
  const words = ({ name, description }: Operation, inputSchema: unknown) => {
    const id = createHash('sha256')
      .update(canonicalJson([name, description]))
      .digest('hex');
    const mark = { id: id.slice(0, 16), source: name, origin: null };
    return canonicalJson({ name, description: wrapUntrusted(description, mark), inputSchema });
  };

  return async (
    run: ToolsOfRun,
    native: Pick<Tools, 'names' | 'classes'>,
    keep: (bytes: Uint8Array) => Promise<string>,
    lockOf: (id: string) => Promise<Uint8Array>,
  ): Promise<CarriedTools> => {
    const { runId, sessionId, agentId, hostId, worktreeId, profileId, tainted } = run;
    const alone = run.isNext ? hostId : undefined;
    const names = new Set(native.names);
    const classes = [...native.classes];
    const mcpTools: BundleMcpTool[] = [];
    const mcpServers: Tools['mcpServers'] = [];
    const used = new Map<string, BundleAccount>();
    const grants = new Map<string, Tools['grants'][number]>();
    const refs = new Map<string, Refs[number]>();
    const declare = (ref: string, kind: Refs[number]['kind']) =>
      refs.set(ref, { ref: ref as Ref, kind });

    // A request of a stranger gets nothing of a person's accounts before there is a run (L16 §5.4).
    const ctx = {
      ...(run.isNext ? {} : { runId }),
      ...{ agentId, sessionId: run.isNext && !run.isExternal ? '' : sessionId },
    };
    const views = new Map(
      deps.registry.discover({ ...ctx, tainted }).map((view) => [view.name, view]),
    );
    const everything = new Map(deps.registry.list().map((view) => [view.name, view]));
    const added = (view: ToolDefinitionView) => {
      const more = view.effectiveClasses.filter((one) => !view.classes.includes(one));
      if (more.length) classes.push({ tool: view.name, classes: more });
    };

    const servers = new Map<string, boolean>();
    /** Whether this server starts on the host. It is in the bundle once. */
    async function there(serverId: string): Promise<boolean> {
      const known = servers.get(serverId);
      if (known !== undefined) return known;
      const found = carryServer(k.db, serverId);
      const own = found?.hostId === hostId;
      servers.set(serverId, own);
      if (!found || !own) return false;
      const { server, lockId } = found;
      const { kind } = server.launch;
      if (kind === 'npm' || kind === 'pypi')
        await deps.runtime(hostId, kind === 'npm' ? 'node' : 'uv');
      const lock = lockId === undefined ? undefined : await keep(await lockOf(lockId));
      for (const entry of [...server.args, ...server.env])
        if (typeof entry === 'object' && 'ref' in entry) declare(entry.ref, 'mcp-env');
      const pins = { ...server.pins, ...(lock === undefined ? {} : { lock }) };
      mcpServers.push({ ...server, pins } as Tools['mcpServers'][number]);
      for (const { name, definition, raised } of carryTools(k.db, serverId)) {
        const view = everything.get(name);
        if (!view?.enabled || view.originRef !== serverId) continue;
        mcpTools.push({ serverId: server.id, name, definition, raised, via: 'host' });
        added(view);
      }
      return true;
    }
    const home = (op: Operation, serverId: string, schema: unknown) =>
      mcpTools.push({
        ...{ serverId: serverId as BundleMcpTool['serverId'], name: op.name },
        ...{ definition: words(op, schema), raised: [], via: 'home' },
      });
    function use(integrationId: string, accountId: string, via: 'host' | 'home'): boolean {
      if (used.get(accountId)?.via === 'host') return true;
      const entry = accounts.entry(integrationId, accountId, via, alone);
      if (!entry) return false;
      used.set(accountId, entry);
      for (const { ref } of entry.credentials) declare(ref, 'integration');
      return true;
    }

    const scope = d.scope(ctx);
    const open = scope && scope.deliveringAccountId !== null ? scope : undefined;
    for (const op of open ? operations(d, open) : []) {
      const { serverId } = op.target;
      if (!op.integrationId) {
        if (serverId && !(await there(serverId)) && views.has(op.name))
          home(op, serverId, op.schema);
        continue;
      }
      const exposed = open && d.policy.expose(policyTool(op, open));
      const view = views.get(op.name);
      if (!exposed || !view) continue;
      if (serverId) {
        const { accountId } = op.target;
        if (accountId && exposed.accountIds.includes(accountId as never))
          if (use(op.integrationId, accountId, 'home')) home(op, serverId, exposed.schema);
        continue;
      }
      const id = op.integrationId;
      const all = linked.all(id, agentId) as string[];
      const grant = deps.grant(id, agentId);
      const goes =
        grant !== undefined &&
        open.deliveringAccountId === undefined &&
        !STAYS.has(`${id}:`) &&
        !STAYS.has(`${id}:${op.raw}`) &&
        all.length === exposed.accountIds.length &&
        accounts.travel(id, all, alone);
      for (const accountId of exposed.accountIds)
        if (use(id, accountId, goes ? 'host' : 'home') && !goes)
          home(op, accountId, exposed.schema);
      if (!goes) continue;
      names.add(op.name);
      grants.set(id, grant);
      added(view);
    }

    if (
      mcpServers.length > MOST.servers ||
      mcpTools.length > MOST.tools ||
      mcpTools.some(({ definition }) => definition.length > MOST.definition)
    )
      throw new KodaError('host.bundle_too_large');

    const git = accounts.git(worktreeId, profileId, native.names);
    if (git) {
      const other = used.get(git.accountId);
      used.set(git.accountId, { ...git, via: other?.via ?? 'home' });
      if (other?.via !== 'host') for (const { ref } of git.credentials) declare(ref, 'git');
    }
    const env = deps.env(hostId).map((entry) => {
      if ('value' in entry) return { key: entry.key, value: entry.value };
      declare(entry.secretRef, 'env');
      return { key: entry.key, ref: entry.secretRef as Ref };
    });
    return {
      ...{ names: [...names], classes, grants: [...grants.values()] },
      ...{ accounts: [...used.values()], mcpServers, mcpTools, env },
      credentialRefs: [...refs.values()],
    };
  };
}
