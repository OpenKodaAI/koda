import type { SandboxStatus } from '@koda/contracts/entities/guardrails';
import type { ChangeFeed, Db } from '../db';
import { KodaError, type Clock } from '../kernel';
import type {
  CoveredWriter,
  ExecuteAdmission,
  HostSandboxStatus,
  Sandbox,
  TargetKey,
  UnsandboxedTarget,
  UnsandboxedTargets,
} from './ports';

/**
 * `unsandboxed_targets` (L09 §2.4, §5.10; core4#10, core5#7): one switch and one acknowledgement
 * per execution target (`local` or a host's `hst_` id). The table is a `default` covered table:
 * a missing row is the compiled default — on for the local Windows target, where no sandbox
 * exists, off everywhere else; never acknowledged.
 *
 * - Turning the switch on is a widening: local-desktop only (`rpc.forbidden` otherwise), with the
 *   acknowledgement given now or before (`guardrail.unsandboxed_ack_required`), signed through
 *   M's covered write (which fails `vault.locked` while the vault is not unlocked).
 * - Turning it off is a narrowing: any principal the procedure admits, applied at once, also
 *   while locked (M's overlay).
 * - Until a target is acknowledged and while it has no active sandbox, runs on it are capped at
 *   `auto-edit`.
 */

interface Row {
  allow_unsandboxed: number;
  ack_at: number | null;
  ack_source: string | null;
}

export function createUnsandboxedTargets(deps: {
  db: Db;
  clock: Clock;
  platform: NodeJS.Platform;
  sandbox: Pick<Sandbox, 'status' | 'reasonKey'>;
  hosts: HostSandboxStatus;
  covered: CoveredWriter;
  /** The change feed: `guardrails.state` subscribers re-read on the `guardrails` topic. */
  feed: Pick<ChangeFeed, 'append'>;
  /**
   * M's reader (L03 §5.14): the row as decisions see it — overlay narrowings applied, and every
   * row narrowed to its default until the vault is unlocked and verified. Absent in unit tests.
   */
  effective?: (row: Row & { target_key: string }) => Row | null;
  /**
   * M's read of a target with no row (its default): overlay narrowings applied, and a row this
   * process verified and that was deleted since read at its last verified values (round 2 N9).
   */
  absent?: (row: Row & { target_key: string }) => Row | null;
}): UnsandboxedTargets {
  const read = (target: TargetKey): Row | undefined => {
    const row = deps.db.conn
      .prepare(
        `SELECT target_key, allow_unsandboxed, ack_at, ack_source FROM unsandboxed_targets
          WHERE target_key = ?`,
      )
      .get(target) as (Row & { target_key: string }) | undefined;
    if (!row) {
      if (!deps.absent) return undefined;
      const dflt = {
        target_key: target,
        allow_unsandboxed: target === 'local' && deps.platform === 'win32' ? 1 : 0,
        ack_at: null,
        ack_source: null,
      };
      return deps.absent(dflt) ?? undefined;
    }
    if (!deps.effective) return row;
    return deps.effective(row) ?? undefined;
  };

  const get = (target: TargetKey): UnsandboxedTarget => {
    const row = read(target);
    if (!row) {
      return {
        target,
        allowUnsandboxed: target === 'local' && deps.platform === 'win32',
        acknowledged: false,
      };
    }
    return {
      target,
      allowUnsandboxed: row.allow_unsandboxed === 1,
      acknowledged: row.ack_at !== null,
    };
  };

  const statusOf = (target: TargetKey): SandboxStatus =>
    target === 'local' ? deps.sandbox.status() : (deps.hosts.status(target) ?? 'unavailable');

  const reasonOf = (target: TargetKey) =>
    target === 'local' ? deps.sandbox.reasonKey() : deps.hosts.reasonKey(target);

  const write = (
    target: TargetKey,
    values: { allow_unsandboxed: number; ack_at: number | null; ack_source: string | null },
    exists: boolean,
    via: CoveredWriter['widen'],
  ) =>
    via(
      { table: 'unsandboxed_targets', key: target, op: exists ? 'update' : 'insert', values },
      (tx) => {
        tx.conn
          .prepare(
            `INSERT INTO unsandboxed_targets (target_key, allow_unsandboxed, ack_at, ack_source)
             VALUES (?, ?, ?, ?)
             ON CONFLICT (target_key) DO UPDATE SET allow_unsandboxed = excluded.allow_unsandboxed,
               ack_at = excluded.ack_at, ack_source = excluded.ack_source`,
          )
          .run(target, values.allow_unsandboxed, values.ack_at, values.ack_source);
        deps.feed.append(tx, [{ topic: 'guardrails', entityId: null, op: 'invalidate' }]);
      },
    );

  return {
    get,
    async set(input, principal) {
      const target = input.hostId ?? 'local';
      const row = read(target);
      const current = get(target);
      if (input.value) {
        if (principal !== 'local-desktop') throw new KodaError('rpc.forbidden');
        if (!current.acknowledged && input.acknowledge !== true) {
          throw new KodaError('guardrail.unsandboxed_ack_required');
        }
        const ack = row?.ack_at ?? null;
        await write(
          target,
          {
            allow_unsandboxed: 1,
            ack_at: ack ?? deps.clock.now(),
            ack_source: ack === null ? 'guardrails' : (row?.ack_source ?? 'guardrails'),
          },
          row !== undefined,
          deps.covered.widen,
        );
      } else {
        await write(
          target,
          {
            allow_unsandboxed: 0,
            ack_at: row?.ack_at ?? null,
            ack_source: row?.ack_source ?? null,
          },
          row !== undefined,
          deps.covered.narrow,
        );
      }
      return get(target);
    },
    modeCap(target) {
      return statusOf(target) !== 'active' && !get(target).acknowledged ? 'auto-edit' : null;
    },
    admitExecute(target): ExecuteAdmission {
      const status = statusOf(target);
      if (status === 'active') return { kind: 'sandboxed' };
      const free = target !== 'local' && status === 'unsandboxed';
      if (free || get(target).allowUnsandboxed) return { kind: 'unsandboxed' };
      return {
        kind: 'denied',
        reason: 'sandbox_unavailable',
        reasonKey: reasonOf(target),
      };
    },
    rows() {
      return ['local', ...deps.hosts.ids()].map((target) => ({
        ...get(target),
        status: statusOf(target),
        reasonKey: reasonOf(target),
      }));
    },
  };
}
