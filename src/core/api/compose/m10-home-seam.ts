import type { Delegations, HomeCallRow, HomeCalls } from '../../hosts';
import { KodaError } from '../../kernel';
import type { ProviderNet, Providers } from '../../providers';
import {
  HomeAnswerSchema,
  HomeCallSchema,
  type HomeTool,
  type HostSeam,
  type StoredCall,
} from '../../work/hosts';
import { originOfModel } from './m10-bundle-models';
import type { HostLinks } from './m10-hosts';
import type { DesktopInstalls } from './m10-installs';
import type { Kernel } from './types';

/** What the owner of hosts knows for the automations and the calls there (L18 §5.13, L24b §5.19). */

/** What became an approval says so by its own id, which the owner of the tool gave it. */
const APPROVAL = `select id from approvals where run_id = ? and tool_name = ? and state = 'pending'
  and instr(coalesce(subject_ref, ''), ?) > 0 order by requested_at desc, rowid desc limit 1`;

const storedCall = (row: HomeCallRow): StoredCall => ({
  ...{ hostId: row.hostId, callId: row.callId, rootRunId: row.rootRunId, runId: row.runId },
  ...{ seq: row.seq, tool: row.tool as HomeTool, outcome: row.outcome },
  answer: HomeAnswerSchema.parse(row.answer),
  payload: row.outcome === 'needs_user' ? HomeCallSchema.parse(row.payload) : null,
});

export function homeSeam(
  k: Kernel,
  links: HostLinks,
  {
    calls,
    delegations,
    installs,
    directory,
    net,
  }: {
    calls: HomeCalls;
    delegations(): Delegations;
    installs: Pick<DesktopInstalls, 'records' | 'ahead' | 'idOf'>;
    directory: Pick<Providers['directory'], 'model' | 'connection' | 'credentials'>;
    net: Pick<ProviderNet, 'keyOrigin' | 'checkBaseUrl'>;
  },
): HostSeam {
  const { rows, cores } = links;
  const { conn } = k.db;
  const modelOf = conn.prepare('select model_id from agents where id = ?').pluck();
  const login = conn
    .prepare(
      `select 1 from provider_credentials where kind = 'cli' and host_id = ? and runtime = ?
         and connection_id = ? and status <> 'signed-out' limit 1`,
    )
    .pluck();
  const model = (agentId: string, id: string | null) =>
    directory.model(id ?? (modelOf.get(agentId) as string));
  /** A server of this computer has nobody who leads to it while the desktop is away (§5.15). */
  function isHere(modelId: string): boolean {
    const found = directory.model(modelId);
    const connection = found && directory.connection(found.connectionId);
    // Those are the ones that a link leads to (`localModels`).
    const isLocal =
      found && directory.credentials(found.connectionId).some(({ kind }) => kind === 'local');
    if (!connection || !isLocal) return false;
    const { brand, baseUrl } = connection;
    const origin = originOfModel(net, {
      modelId: modelId as `${string}:${string}`,
      connection: { kind: 'local', brand, label: '', ...(baseUrl === null ? {} : { baseUrl }) },
    });
    return net.checkBaseUrl(origin, { hasKey: false }).loopback;
  }
  const approval = k.db.conn.prepare(APPROVAL).pluck();

  /** Which approval a call waits for, so its end can end the call. */
  function waitsFor({ runId, tool, answer }: StoredCall): { approvalId: string } | null {
    if (answer.status !== 'pending_approval') return null;
    const { memory_id, skill_id } = answer.output as { memory_id?: string; skill_id?: string };
    const found: unknown = approval.get(runId, tool, memory_id ?? skill_id ?? '');
    return typeof found === 'string' ? { approvalId: found } : null;
  }

  return {
    host(hostId) {
      const row = rows.find(hostId);
      if (row?.mode !== 'remote-core') return undefined;
      return {
        ...{ id: row.id, name: row.name, autonomous: row.autonomy === 'on' },
        webhookBase: row.autonomy_webhook_base,
        linked: cores.current(hostId) !== undefined,
        // Each reconcile says what time it is there. Before the first one nothing was fired there.
        clockAhead: installs.ahead(hostId),
      };
    },
    /** The Core of the host is one by itself. An agent program needs somebody signed in there. */
    hasRuntime(hostId, agentId) {
      const found = model(agentId, null);
      if (!found || found.profile.runtime === 'native') return true;
      return login.get(hostId, found.profile.runtime, found.connectionId) === 1;
    },
    reachesModel(_hostId, { agentId, modelId }) {
      const found = model(agentId, modelId);
      return found !== undefined && found.enabled && found.available && !isHere(found.id);
    },
    async hasPath(hostId, path) {
      const { files } = await links.drivers.of(hostId).driver();
      return (await files.stat(path))?.kind === 'dir';
    },
    installs: installs.records,
    async runNow(hostId, automationId, kind) {
      const installId = installs.idOf(hostId, automationId);
      if (installId === undefined) throw new KodaError('automation.not_installed');
      const session = cores.current(hostId);
      if (!session) throw new KodaError('host.offline', { params: { hostId } });
      await session.ready;
      const { arnId } = await session.call.hostlink.automations.runNow(
        {
          ...{ installId, controlId: k.ids.ulid() },
          kind: kind === 'test' ? 'test' : 'run_now',
        },
        { signal: session.signal },
      );
      return arnId;
    },
    calls: {
      find(hostId, callId) {
        const row = calls.find(hostId, callId);
        return row && storedCall(row);
      },
      save(tx, call) {
        const { answer, outcome } = call;
        const code = answer.status === 'needs_user' ? answer.code : undefined;
        calls.save(
          tx,
          { ...call, payload: outcome === 'pending_approval' ? waitsFor(call) : call.payload },
          code,
        );
      },
      applied: calls.applied,
    },
    /**
     * The worker is queued already, where its conversation lives (§5.32). Its caller waits on the
     * host in both cases, also for a worker that the host never gets.
     */
    place(tx, { wanted, ...placement }) {
      delegations().add(tx, placement);
      return wanted;
    },
    detach: (tx, hostId, callId) => delegations().detach(tx, hostId, callId),
  };
}
