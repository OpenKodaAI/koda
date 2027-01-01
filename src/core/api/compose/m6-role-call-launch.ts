import { opendir } from 'node:fs/promises';
import { KodaError } from '../../kernel';
import type { RoleInstallation } from '../../model-policy';
import type { ExternalKind, ExternalOneShot, ExternalStart } from '../../runtimes';
import type { Workspace } from '../../workspace';

interface Launch extends RoleInstallation {
  fullAccessAuthorized?: boolean;
  argv: readonly string[];
  env: Readonly<Record<string, string>>;
  runtimeEnvKeys?: readonly string[];
  mediation: 'http-hook' | 'helper' | 'none' | 'handler' | 'acp';
  sandboxed: boolean;
  steer: boolean;
  effort: boolean;
}

interface Scratch {
  dir: string;
  check(): Promise<void>;
  write(name: string, bytes: Uint8Array): Promise<void>;
  close(): Promise<void>;
}

export interface RoleLaunchDeps {
  installs(): {
    prepare(credentialId: string, host: null): Promise<RoleInstallation>;
    launch(kind: ExternalKind, start: ExternalStart, childId?: string | null): Promise<Launch>;
    release(sessionId: string): void;
  };
  workspace(cwd: string): Workspace;
  scratch(root: string): Promise<Scratch>;
}

export type Target = Pick<
  RoleInstallation,
  'credentialId' | 'connectionId' | 'installation' | 'runtime' | 'revision'
>;
const blocked = () => new KodaError('runtime.blocked_by_policy');

export function checkInstallation(target: Target, facts: RoleInstallation) {
  if (!facts.oneShot || !facts.version) throw new KodaError('runtime.one_shot_unsupported');
  if (
    // A one-shot call has no folder and no tools, so nothing of a host is needed for it.
    facts.hostId !== null ||
    target.credentialId !== facts.credentialId ||
    target.connectionId !== facts.connectionId ||
    target.installation !== facts.installation ||
    target.revision !== facts.revision ||
    target.runtime !== facts.runtime
  )
    throw blocked();
}

interface Lease {
  target: Target;
  start: ExternalStart;
  cwd: Scratch;
  files?: Scratch;
  authorize(): void;
  requested: boolean;
}

/** The adapter copies a start by spread. Only the original workspace and signal carry authority. */
export function roleLaunches(root: string, d: RoleLaunchDeps) {
  const issued = new WeakSet<Workspace>();
  const signals = new WeakSet<AbortSignal>();
  const active = new WeakMap<Workspace, Lease>();
  const pending = new WeakMap<ExternalOneShot, Lease>();
  const owns = (start: ExternalStart) => issued.has(start.workspace) || signals.has(start.signal);

  function verify(start: ExternalStart, kind?: ExternalKind) {
    const lease = active.get(start.workspace);
    if (!lease || (kind && kind !== lease.target.runtime)) throw blocked();
    const expected = lease.start;
    if (
      start.resumeExternalId !== undefined ||
      start.signal.aborted ||
      start.workspace.target.kind !== 'local' ||
      Object.keys(start).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([k, v]) => start[k as keyof ExternalStart] !== v)
    )
      throw blocked();
    lease.authorize();
    return lease;
  }

  // A workspace listing applies ignore rules. Scratch must have no entries at all.
  async function empty(cwd: Scratch) {
    await cwd.check();
    const handle = await opendir(cwd.dir);
    try {
      await cwd.check();
      if (await handle.read()) throw blocked();
    } finally {
      await handle.close();
    }
    await cwd.check();
  }

  async function oneShotStart(kind: ExternalKind, input: ExternalOneShot) {
    const lease = pending.get(input);
    if (!lease) throw blocked();
    pending.delete(input);
    verify(lease.start, kind);
    return lease.start;
  }

  async function scratch(start: ExternalStart) {
    const lease = verify(start);
    if (!lease.requested) {
      lease.requested = true;
      return lease.cwd;
    }
    // Claude also needs private files, separate from the empty working directory.
    if (lease.target.runtime !== 'claude-cli' || lease.files) throw blocked();
    const files = await d.scratch(root);
    try {
      verify(start);
      if (files.dir === lease.cwd.dir || lease.files) throw blocked();
      lease.files = files;
      return files;
    } catch (error) {
      await files.close();
      throw error;
    }
  }

  async function launch(kind: ExternalKind, start: ExternalStart, spawn = true) {
    const lease = verify(start, kind);
    if (!lease.requested) throw blocked();
    const receipt = await d
      .installs()
      .launch(kind, lease.start, spawn ? lease.start.sessionId : null);
    checkInstallation(lease.target, receipt);
    if (receipt.fullAccessAuthorized) throw blocked();
    verify(start, kind);
    await empty(lease.cwd);
    verify(start, kind);
    const { argv, env, runtimeEnvKeys, mediation, sandboxed, oneShot, steer, effort, revision } =
      receipt;
    return {
      argv,
      env,
      mediation,
      sandboxed,
      oneShot,
      steer,
      effort,
      revision,
      ...(runtimeEnvKeys ? { runtimeEnvKeys } : {}),
      fullAccessAuthorized: false,
    };
  }

  async function bind(
    target: Target,
    input: ExternalOneShot,
    agentId: string,
    sessionId: string,
    authorize: () => void,
  ) {
    const cwd = await d.scratch(root);
    try {
      authorize();
      const workspace = d.workspace(cwd.dir);
      if (issued.has(workspace) || workspace.target.kind !== 'local') throw blocked();
      const start: ExternalStart = Object.freeze({
        sessionId,
        agentId,
        credentialId: target.credentialId,
        installation: target.installation,
        cwd: cwd.dir,
        hostId: null,
        drive: 'local',
        workspace,
        model: input.model,
        permissionMode: 'plan',
        instructions: input.system,
        bridge: null,
        signal: input.signal,
      });
      await empty(cwd);
      authorize();
      const lease: Lease = { start, target, cwd, authorize, requested: false };
      issued.add(workspace);
      signals.add(input.signal);
      pending.set(input, lease);
      active.set(workspace, lease);
      return async () => {
        pending.delete(input);
        active.delete(workspace);
        try {
          d.installs().release(sessionId);
        } finally {
          await Promise.all([cwd.close(), lease.files?.close()]);
        }
      };
    } catch (error) {
      await cwd.close();
      throw error;
    }
  }
  return { bind, owns, oneShotStart, scratch, launch };
}

/** Stale one-shot starts stay on the role path, where their expired grant is rejected. */
export function roleAdapterPorts<L, S>(
  roles: Omit<ReturnType<typeof roleLaunches>, 'bind'>,
  regular: {
    launch(kind: ExternalKind, start: ExternalStart, spawn?: boolean): Promise<L>;
    scratch(start: ExternalStart): Promise<S>;
  },
) {
  return {
    oneShotStart: roles.oneShotStart,
    launch(kind: ExternalKind, start: ExternalStart, spawn?: boolean) {
      return (roles.owns(start) ? roles : regular).launch(kind, start, spawn);
    },
    scratch(start: ExternalStart) {
      return (roles.owns(start) ? roles : regular).scratch(start);
    },
  };
}
