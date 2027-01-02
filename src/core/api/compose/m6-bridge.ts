import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { KodaError } from '../../kernel';
import {
  createExternalRuntimes,
  openRuntimeBridge,
  createRuntimeScratch,
  riskClasses,
  runtimeKindOf,
  type AdapterDeps,
  type AdapterLaunch,
  type ExternalRuntimes,
  type ExternalStart,
  type ExternalTurn,
} from '../../runtimes';
import type { SecretRedactor } from '../../secrets';
import { blocked, runtimeAccess, type RuntimeAccess } from './m6-bridge-access';
import { enterBridgeTurn } from './m6-bridge-turn';
import type { HostBridgeOwner, HostBridges } from './m10-host-bridge';
import { roleAdapterPorts, type RoleCalls } from './m6-role-call';
import type { M3Area } from './m3';
import type { RunnerArea } from './runner';
import type { Kernel } from './types';

export interface M6BridgeDeps {
  m3: M3Area;
  runner(): Pick<RunnerArea, 'pipeline' | 'waits'>;
  roles?: RoleCalls;
  redactor: SecretRedactor;
  adapters: Omit<
    AdapterDeps,
    | 'permission'
    | 'clientTool'
    | 'riskClasses'
    | 'finished'
    | 'prepareBridge'
    | 'enterTurn'
    | 'scratch'
  >;
  /** Verified deployment prefix, without any runtime-selected arguments. */
  helper?(): { command: string; args: readonly string[] } | undefined;
  tokenVia(start: ExternalStart): 'env' | 'file';
  active(start: ExternalStart, turn: ExternalTurn, pid: number): boolean;
  crossSession(start: ExternalStart, pid: number): void;
  /** The CLIs of SSH hosts. Without it none starts there. */
  hosts?: HostBridges;
  random?(n: number): Buffer;
}
export interface M6Bridge extends ExternalRuntimes {
  hasMediated(runId: string, callId: string): boolean;
  releaseMediated(turn: ExternalTurn): void;
}
interface Owner {
  pid: number | null;
  externalId: string | null;
  access: RuntimeAccess;
  live?: ReturnType<typeof enterBridgeTurn> | undefined;
  started: boolean;
  revoked: boolean;
}

function transport(d: M6BridgeDeps, start: ExternalStart, base: AdapterLaunch) {
  const via = d.tokenVia(start);
  const kind = runtimeKindOf(start);
  if (start.drive !== 'local' || start.hostId !== null || start.bridge) throw blocked();
  if (via !== 'env' && via !== 'file') throw blocked();
  if (base.mediation === 'http-hook' && via === 'file') throw blocked();
  const needsHelper =
    via === 'file' || kind === 'acp' || kind === 'copilot' || base.mediation === 'helper';
  const helper = needsHelper ? d.helper?.() : undefined;
  if (needsHelper && !helper?.command) throw new KodaError('runtime.helper_unavailable');
  return { helper, via };
}

export function createM6Bridge(k: Kernel, d: M6BridgeDeps): M6Bridge {
  const owners = new Map<ExternalStart, Owner>();
  const histories = new Map<string, { turn: ExternalTurn; ids: Set<string> }>();
  const namespace = k.ids.ulid();
  const owner = (start: ExternalStart, pid?: number) => {
    const current = owners.get(start);
    if (!current || current.revoked || (pid !== undefined && current.pid !== pid)) throw blocked();
    return current;
  };
  const bound = (start: ExternalStart, turn: ExternalTurn, pid?: number) => {
    const live = owner(start, pid).live;
    if (!live || live.turn !== turn) throw blocked();
    return live;
  };

  function privateScratch(start: ExternalStart) {
    if (start.drive !== 'local' || start.hostId !== null) throw blocked();
    return createRuntimeScratch(k.opened.layout.root);
  }
  const prepareBridge: NonNullable<AdapterDeps['prepareBridge']> = async (start, base) => {
    const local = start.hostId === null ? transport(d, start, base) : undefined;
    if (owners.has(start)) throw blocked();
    const state: Owner = {
      pid: null,
      externalId: null,
      started: false,
      revoked: false,
      access: runtimeAccess(k, d, start),
    };
    owners.set(start, state);
    const attached = () => !state.revoked && owners.get(start) === state;
    const revoke = () => {
      state.revoked = true;
      state.live?.revoke();
      if (owners.get(start) === state) owners.delete(start);
    };
    const authority: HostBridgeOwner = {
      attached,
      random: d.random ?? randomBytes,
      get mediation() {
        if (!attached() || !state.live) throw blocked();
        return state.live.callbacks;
      },
      startup: () => (attached() && !!state.pid && !state.started ? state.access.startup() : null),
      active() {
        if (!attached() || !state.pid || !state.live?.active()) return null;
        return { start, turn: state.live.turn, pid: state.pid };
      },
      rejected(count) {
        if (!attached()) return;
        k.db.write((tx) =>
          k.events.append(tx, {
            name: 'runtime.bridge_rejected',
            audit: true,
            principal: 'system',
            payload: { sessionId: start.sessionId, hostId: start.hostId, count },
          }),
        );
      },
      crossSession() {
        if (!attached() || !state.pid) return;
        state.revoked = true;
        state.live?.revoke();
        d.crossSession(start, state.pid);
      },
    };
    let scratch: Awaited<ReturnType<typeof privateScratch>> | undefined;
    try {
      if (!local) {
        if (!d.hosts) throw blocked();
        const there = await d.hosts(start, base, authority);
        return {
          ...there,
          async close() {
            revoke();
            await there.close();
          },
        };
      }
      const { helper, via } = local;
      if (via === 'file') scratch = await privateScratch(start);
      const { active, startup, rejected, crossSession, random } = authority;
      const endpoint = await openRuntimeBridge({
        ...{ active, rejected, crossSession, random },
        ...(startup ? { startup } : {}),
        clock: k.clock,
        namespace,
        sessionId: start.sessionId,
        processId: k.ids.ulid(),
        helper: !!helper,
        ...(scratch
          ? { tokenFile: join(scratch.dir, 'bridge.token'), verifyTokenDir: scratch.check }
          : {}),
        get mediation() {
          return authority.mediation;
        },
      });
      return {
        spec: endpoint.spec,
        ...(scratch ? { check: scratch.check } : {}),
        launch: {
          ...base,
          env: { ...base.env, ...endpoint.env },
          ...(helper
            ? { helper: { command: helper.command, prefix: helper.args, args: endpoint.args } }
            : {}),
        },
        async close() {
          revoke();
          try {
            await endpoint.close();
          } finally {
            await scratch?.close();
          }
        },
      };
    } catch (error) {
      revoke();
      await scratch?.close();
      throw error;
    }
  };
  const regular = { launch: d.adapters.launch, scratch: privateScratch };
  const ports = d.roles ? roleAdapterPorts(d.roles, regular) : regular;
  const registry = createExternalRuntimes({
    ...d.adapters,
    scratch: ports.scratch,
    async launch(kind, start, spawn) {
      const base: AdapterLaunch = await ports.launch(kind, start, spawn);
      // The same launch port serves one-shot work. It must never carry a prior bridge.
      if (
        base.helper ||
        Object.keys(base.env).some((key) => key.toUpperCase() === 'KODA_BRIDGE_TOKEN')
      ) {
        base.releaseChild?.();
        throw blocked();
      }
      return base;
    },
    prepareBridge,
    lifecycle(start, event) {
      const state = owners.get(start);
      if (!state || !Number.isSafeInteger(event.pid) || event.pid < 1) throw blocked();
      if (event.type === 'started') {
        if (state.pid !== null || state.revoked) throw blocked();
        state.pid = event.pid;
      } else {
        if (state.pid !== event.pid) throw blocked();
        state.revoked = true;
        state.live?.revoke();
        owners.delete(start);
      }
      d.adapters.lifecycle(start, event);
    },
    async established(start, pid, externalId) {
      const state = owner(start, pid);
      await d.adapters.established(start, pid, externalId);
      if (owner(start, pid) !== state) throw blocked();
      state.externalId = externalId;
    },
    enterTurn(start, turn, pid, signal) {
      const state = owner(start, pid);
      if (state.live || !state.externalId || histories.has(turn.runId)) throw blocked();
      const ids = new Set<string>();
      const live = enterBridgeTurn(k, d, {
        start,
        turn,
        pid,
        signal,
        ids,
        externalId: state.externalId,
        access: state.access,
        owned: () => !state.revoked && owners.get(start) === state && state.pid === pid,
      });
      state.live = live;
      state.started = true;
      histories.set(turn.runId, { turn, ids });
      return async () => {
        try {
          await live.close();
        } finally {
          if (state.live === live) state.live = undefined;
        }
      };
    },
    permission: (s, t, r, a) => bound(s, t, r.pid).callbacks.permission(s, t, r, a),
    clientTool: (s, t, r, a) => bound(s, t, r.pid).callbacks.clientTool(s, t, r, a),
    finished: (s, t, id, status, message) =>
      bound(s, t).finished(id, status === undefined || status === 'ok', message),
    riskClasses: (kind, name, input, s, t) =>
      s && t
        ? bound(s, t).callbacks.riskClasses(kind, name, input)
        : riskClasses(kind, name, input),
  });
  return {
    ...registry,
    hasMediated: (runId, id) => histories.get(runId)?.ids.has(id) ?? false,
    releaseMediated(turn) {
      if (histories.get(turn.runId)?.turn === turn) histories.delete(turn.runId);
    },
    async close() {
      try {
        await registry.close();
      } finally {
        histories.clear();
      }
    },
  };
}
