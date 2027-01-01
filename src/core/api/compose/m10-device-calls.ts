import { idPrefix, type IdPrefix } from '@koda/contracts/ids';
import { writePersistently } from '../../db';
import type { ApprovalsService, LimitsService, RemoteCalls } from '../../guardrails';
import type { CallApprovals, CardDeps, DeviceCallsArea } from '../../remote';
import type { SecretRedactor } from '../../secrets';
import type { TerminalRemote } from '../../terminals';
import type { Late } from './late';
import type { RemoteAccess } from './m10-remote';
import type { Kernel } from './types';

/** The calls of paired devices that wait for the person (L24 §3.4), between L24, L09 and L20. */

/** Where the thing behind an id has its name. The card shows it next to the id. */
const NAMES: Partial<Record<IdPrefix, readonly [table: string, column: string]>> = {
  agt: ['agents', 'name'],
  aut: ['automations', 'name'],
  cnv: ['conversations', 'title'],
  hst: ['hosts', 'name'],
  kno: ['knowledge_items', 'name'],
  prv: ['provider_connections', 'name'],
  rep: ['repos', 'name'],
  trm: ['terminals', 'title'],
  tsk: ['tasks', 'title'],
  wfs: ['workflow_states', 'name'],
  wtr: ['worktrees', 'name'],
  acc: ['integration_accounts', 'name'],
};

export function callCard(k: Pick<Kernel, 'db'>, redactor: SecretRedactor): CardDeps {
  return {
    redact: (text) => redactor.redact(text).text,
    nameOf(id) {
      const prefix = idPrefix(id);
      const place = prefix && NAMES[prefix];
      if (!place) return undefined;
      const [table, column] = place;
      const name = k.db.conn.prepare(`select ${column} from ${table} where id = ?`).pluck().get(id);
      return typeof name === 'string' ? name : undefined;
    },
  };
}

export function callApprovals(
  k: Pick<Kernel, 'db' | 'clock' | 'logger'>,
  approvals: ApprovalsService,
  limits: LimitsService,
): { approvals: CallApprovals; approvalMs(): number } {
  return {
    approvalMs: () => limits.get().remoteCallMinutes * 60_000,
    approvals: {
      raise: ({ deviceId, path, rows }) =>
        k.db.write((tx) =>
          approvals.raise(
            {
              kind: 'remote_call',
              runId: null,
              stepId: null,
              details: { rows: [...rows], external: false, global: false },
              options: ['allow-once', 'deny'],
              reasonCodes: [],
              target: path,
              subjectRef: path,
              requestingDeviceId: deviceId,
            },
            tx,
          ),
        ),
      // It can come out of a transaction that ends a device, or of the end of its connection, where
      // a throw ends the Core and nobody tries again (R5769).
      withdraw: (id) =>
        void writePersistently(k, 'a call that nobody waits for', () => {
          if (k.db.conn.open) k.db.write((tx) => approvals.withdrawCall(tx, id));
        }),
      withdrawAll: () => k.db.write((tx) => approvals.loseCalls(tx)),
      touch: (id) => k.db.whenIdle(() => k.db.write((tx) => approvals.refreshCall(tx, id))),
    },
  };
}

/** L09 and L20 are composed before L24, so each asks for it when a device is there. */
export function lateDeviceCalls(remote: Late<RemoteAccess>): {
  answers: RemoteCalls;
  terminals: TerminalRemote;
  /** L24 is there. The terminals offered their grants before. */
  connect(): void;
} {
  const calls = (): DeviceCallsArea => remote.get().remote.trust.calls;
  let offered: Parameters<TerminalRemote['bind']>[0] | undefined;
  let unbind: (() => void) | undefined;
  return {
    answers: {
      confirms: (id) => calls().answers.confirms(id),
      check: (device, approval, proof) => calls().answers.check(device, approval, proof),
      challengeFor: (device, approval) => calls().answers.challengeFor(device, approval),
      settled: (id, ended) => {
        if (remote.isSet()) calls().answers.settled(id, ended);
      },
    },
    terminals: {
      device: (id) => (remote.isSet() ? calls().terminals.device(id) : undefined),
      approvalMs: () => calls().terminals.approvalMs(),
      request: (call) => calls().terminals.request(call),
      bind(input) {
        offered = input;
        return () => unbind?.();
      },
    },
    connect() {
      if (offered) unbind = calls().terminals.bind(offered);
    },
  };
}
