import type { BridgeParams, CoreToMainMethod } from '@koda/contracts/host-bridge';
import type { GuardrailsState } from '@koda/contracts/entities/guardrails';
import { KodaError } from '../../kernel';
import type { CoveredChange, CoveredTicket, CoveredWrites } from './covered';
import type {
  InFlightWork,
  KillSwitchApprovals,
  KillSwitchBridge,
  KillSwitchRuns,
  SandboxStates,
} from './ports';

/**
 * Test-only fakes for the kill switch and the covered-row protocol (package M's
 * `prepareCovered` / `rowMac`, S's pause pass, T/P's abort, the host bridge). Reached only from
 * `*.test.ts`.
 */

/** M's split write: a ticket signs `mac:<table>:<key>`; `locked` makes `prepare` fail. */
export function fakeCovered(isUnlocked: () => boolean = () => true) {
  const prepared: CoveredChange[][] = [];
  const signed: { table: string; key: string; values: Record<string, unknown> }[] = [];
  const port: CoveredWrites & { prepared: typeof prepared; signed: typeof signed } = {
    prepared,
    signed,
    prepare(changes) {
      if (!isUnlocked()) return Promise.reject(new KodaError('vault.locked'));
      prepared.push([...changes]);
      const ticket: CoveredTicket = {
        sign(table, key, values) {
          signed.push({ table, key, values: { ...values } });
          return `mac:${table}:${key}`;
        },
      };
      return Promise.resolve(ticket);
    },
  };
  return port;
}

/** S's pause pass: counts calls; a run list stands for the paused rows. */
export function fakePauser() {
  const state = { calls: 0 };
  const port: KillSwitchRuns & { state: typeof state } = {
    state,
    pauseAll() {
      state.calls += 1;
    },
  };
  return port;
}

export function fakeApprovalCanceller() {
  const calls: string[] = [];
  const port: KillSwitchApprovals & { calls: string[] } = {
    calls,
    cancel(_scope, reason) {
      calls.push(reason);
      return [];
    },
  };
  return port;
}

export function fakeInFlight() {
  const state = { aborts: 0 };
  const port: InFlightWork & { state: typeof state } = {
    state,
    abortAll() {
      state.aborts += 1;
    },
  };
  return port;
}

export function fakeSandboxStates(rows: GuardrailsState['sandbox'] = []): SandboxStates {
  return { list: () => rows };
}

/** The Core → main bridge: records each call and answers `{ ok: true }`. */
export function fakeBridge() {
  const calls: { method: CoreToMainMethod; params: unknown }[] = [];
  const port: KillSwitchBridge & { calls: typeof calls } = {
    calls,
    call<M extends CoreToMainMethod>(method: M, params: BridgeParams<M>) {
      calls.push({ method, params });
      // Every method the kill switch calls answers `{ ok: boolean }`.
      return Promise.resolve({ ok: true } as never);
    },
  };
  return port;
}
