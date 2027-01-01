import { ExternalRuntimeAcksSchema } from '@koda/contracts/entities/agent-parts';
import type { BundleLogin } from '@koda/contracts/link/logins';
import type { RunBundleV1 } from '@koda/contracts/link/run-bundle';
import type { Db } from '../../db';
import type { EngineRuns } from '../../engine';
import { KodaError } from '../../kernel';
import type { HostRuntimeRun, InstallFacts } from '../../runtimes';
import type { CoveredSigning } from './covered';
import type { M3Area } from './m3';

/**
 * The logins of agent programs on a host with a Core (L05 §5.14.3). This desktop keeps the row of
 * each login there, the consents and the grants, so it chooses. The program and the login stay on
 * the host.
 */

export interface LoginRun {
  runId: string;
  sessionId: string;
  agentId: string;
  hostId: string;
}
/** `ask`: a login that was not used for a day is asked who is signed in. */
export type LoginOf = (
  run: LoginRun,
  model: { connectionId: string; runtime: string; credentialId: string },
  ask: boolean,
) => Promise<BundleLogin>;

/** What the desktop knows about the programs of its hosts. */
export interface HostLogins {
  installs: {
    /** Both take the login of this host for the account of another one. */
    prepare(id: string, hostId: string): Promise<InstallFacts>;
    facts(id: string, hostId: string): InstallFacts;
  };
  hostLogin(run: HostRuntimeRun): BundleLogin;
}

/** The consents to the programs of this host. There, that host is this computer. */
export const acksOn = (hostId: string, stored: unknown) =>
  ExternalRuntimeAcksSchema.parse(JSON.parse(String(stored)))
    .filter(({ targetKey }) => targetKey === hostId)
    .map((ack) => ({ ...ack, targetKey: 'local' as const }));

/**
 * A host keeps a grant until the next bundle, so the turns that use one that was taken back end
 * there like at a stop of the person (R5105). A host that is away is owed the stop.
 */
export function endFullAccess(
  { conn }: Pick<Db, 'conn'>,
  runs: Pick<EngineRuns['service'], 'stop'>,
) {
  const using = conn
    .prepare(
      `select r.id from runs r join host_runs h on h.run_id = r.id
        where h.host_id = ? and h.state in ('dispatching', 'accepted') and r.runtime = ?
          and r.permission_mode = 'full-access'`,
    )
    .pluck();
  return (runtime: string, hostId: string) => {
    for (const runId of using.all(hostId, runtime) as string[])
      runs.stop({ runId }, 'local-desktop');
  };
}

type Chain = Pick<RunBundleV1, 'models' | 'logins'>;
/** The account of a CLI that it begins with, if it begins with one. */
export const loginOf = ({ models, logins }: Chain) =>
  logins.find(({ credentialId }) => credentialId === models[0]?.loginId);

/**
 * A run that this desktop lowers says so in its own row, as one of this computer does (L05 §5.7). The
 * host lowers it once more by itself, and its log tells of that.
 */
export function keepMode(db: Pick<Db, 'write'>) {
  return (runId: string, chain: Chain): void => {
    const first = loginOf(chain);
    if (first)
      db.write((tx) =>
        tx.conn
          .prepare('update runs set permission_mode = ? where id = ? and permission_mode <> ?')
          .run(first.permissionMode, runId, first.permissionMode),
      );
  };
}

export function bundleLogins(deps: {
  m3: Pick<M3Area, 'guardrails'>;
  signing: Pick<CoveredSigning, 'effective'>;
  runtimes(): HostLogins;
}): LoginOf {
  const { policy, runs } = deps.m3.guardrails;
  return async ({ runId, sessionId, agentId, hostId }, model, ask) => {
    const { installs, hostLogin } = deps.runtimes();
    const { credentialId, connectionId, runtime } = await installs[ask ? 'prepare' : 'facts'](
      model.credentialId,
      hostId,
    );
    if (connectionId !== model.connectionId || runtime !== model.runtime)
      throw new KodaError('runtime.host_login_missing');
    const facts = runs.forRun(runId);
    const signed = deps.signing.effective('agents', agentId);
    if (!facts || !signed) throw new KodaError('agent.not_found', { params: { id: agentId } });
    return hostLogin({
      ...{ agentId, hostId, credentialId },
      mode: policy.guardrails.effectiveMode(runId),
      externalAcks: JSON.parse(String(signed['external_runtime_acks'])) as unknown,
      caps: {
        unattended: facts.unattended,
        device: facts.principal.startsWith('device:'),
        external: facts.instructionSource === 'external',
        tainted: policy.taint.state(sessionId) === 'tainted',
      },
    });
  };
}
