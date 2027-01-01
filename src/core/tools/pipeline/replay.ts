import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import * as z from 'zod';
import type { Db, WriteTx } from '../../db';
import type { Clock } from '../../kernel';
import type { ReplayArgs, ToolArgsSealer } from '../ports';
import { canonicalJson } from './calls';

/**
 * The exact arguments a call is replayed with (L08 §5.6 "Replay"; adv-m3 round 2 tools N7).
 * `args_json` is what is stored and shown: redacted, and `{truncated:true}` above 64 KB. A call
 * that may be replayed (`ask`, or in an unknown set) whose `args_json` is not its exact canonical
 * args keeps them sealed under the vault in `tool_call_sealed_args`, bound to its step id; without
 * a vault that can seal they are kept in memory only (lost on restart). A replay reads them back
 * and checks them against `args_digest`; it never runs the redacted copy. The sealed row is
 * deleted when the call concludes or its run ends. A frame gesture has its own lifetime:
 * only the live approval wait can keep the binding, even when the producing run is complete.
 */

const PURPOSE_ROW = z.object({ args_json: z.string(), args_digest: z.string() });
const SEALED_ROW = z.object({ key_id: z.string(), sealed: z.instanceof(Buffer) });
const ArgsSchema = z.record(z.string(), z.unknown());

/** In-memory fallback entries kept at most (oldest dropped). */
const MAX_MEMORY = 256;
const CONCLUDED = "('done', 'failed', 'cancelled', 'skipped')";
const ENDED_RUNS = "('completed', 'failed', 'cancelled')";

// Both storage paths use the same rule. On boot there are no live gestures.
const KEEP = `case when c.view_kind = 'mcp-app' then
    c.status = 'awaiting_approval' and c.approval_id is not null
    and r.status in ('running', 'completed') and c.step_id in (select value from json_each(?))
  else c.status not in ${CONCLUDED} and r.status not in ${ENDED_RUNS} end`;

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

export interface ReplayStore {
  /** In the call's recording transaction: keeps its exact args when `args_json` is not them. */
  keep(tx: WriteTx, stepId: string, args: unknown, argsJson: string, binding?: string): void;
  /** The exact args of a recorded call, verified against its `args_digest`. */
  read(stepId: string): ReplayArgs;
  /** True when a replay source exists (exact `args_json`, a sealed row, or memory). */
  available(stepId: string): boolean;
  /** Drops what concluded calls and ended runs keep (also run at boot). */
  sweep(tx: WriteTx, liveApps?: Iterable<string>): void;
  discard(stepId: string): void;
}

function exactFrom(json: string, digest: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  const args = ArgsSchema.safeParse(parsed);
  if (!args.success || sha256(canonicalJson(args.data)) !== digest) return null;
  return args.data;
}

function fromKept(json: string, digest: string): ReplayArgs {
  const unavailable = { kind: 'unavailable' as const, code: 'vault.unreadable' as const };
  if (!json.startsWith('[')) {
    const args = exactFrom(json, digest);
    return args ? { kind: 'ok', args } : unavailable;
  }
  try {
    const [binding, args] = z
      .tuple([z.string().regex(/^[a-f0-9]{64}$/), ArgsSchema])
      .parse(JSON.parse(json));
    return sha256(canonicalJson(args)) === digest ? { kind: 'ok', args, binding } : unavailable;
  } catch {
    return unavailable;
  }
}

export function createReplayStore(deps: {
  db: Db;
  clock: Clock;
  sealer?: ToolArgsSealer | undefined;
}): ReplayStore {
  const memory = new Map<string, string>();
  const c = deps.db.conn;
  const callRow = c.prepare('select args_json, args_digest from tool_calls where step_id = ?');
  const sealedRow = c.prepare('select key_id, sealed from tool_call_sealed_args where step_id = ?');

  const remember = (stepId: string, json: string) => {
    memory.delete(stepId);
    memory.set(stepId, json);
    while (memory.size > MAX_MEMORY) {
      const oldest = memory.keys().next();
      if (oldest.done) break;
      memory.delete(oldest.value);
    }
  };

  const sealedOf = (stepId: string) => {
    const raw: unknown = sealedRow.get(stepId);
    const parsed = SEALED_ROW.safeParse(raw);
    return parsed.success ? { keyId: parsed.data.key_id, sealed: parsed.data.sealed } : null;
  };

  return {
    keep(tx, stepId, args, argsJson, binding) {
      // A tuple is distinct from every legal argument object, including legacy sealed rows.
      const exact = canonicalJson(binding ? [binding, args] : args);
      if (exact === argsJson) return;
      const sealed = deps.sealer?.seal(stepId, exact) ?? null;
      if (sealed === null) {
        tx.afterCommit(() => remember(stepId, exact));
        return;
      }
      tx.conn
        .prepare(
          `insert into tool_call_sealed_args (step_id, key_id, sealed, created_at)
           values (?, ?, ?, ?) on conflict (step_id) do update
             set key_id = excluded.key_id, sealed = excluded.sealed`,
        )
        .run(stepId, sealed.keyId, sealed.sealed, deps.clock.now());
    },
    read(stepId) {
      const row = PURPOSE_ROW.safeParse(callRow.get(stepId));
      if (!row.success) return { kind: 'unavailable', code: 'vault.unreadable' };
      const digest = row.data.args_digest;
      const kept = memory.get(stepId);
      if (kept !== undefined) return fromKept(kept, digest);
      const sealed = sealedOf(stepId);
      if (sealed && deps.sealer) {
        const opened = deps.sealer.open(stepId, sealed);
        if (opened.kind === 'locked') return { kind: 'unavailable', code: 'vault.locked' };
        if (opened.kind === 'ok') return fromKept(opened.json, digest);
      }
      const direct = exactFrom(row.data.args_json, digest);
      return direct
        ? { kind: 'ok', args: direct }
        : { kind: 'unavailable', code: 'vault.unreadable' };
    },
    available(stepId) {
      const row = PURPOSE_ROW.safeParse(callRow.get(stepId));
      if (!row.success) return false;
      if (exactFrom(row.data.args_json, row.data.args_digest)) return true;
      return memory.has(stepId) || sealedOf(stepId) !== null;
    },
    discard(stepId) {
      memory.delete(stepId);
      deps.db.write((tx) => {
        tx.conn.prepare('delete from tool_call_sealed_args where step_id = ?').run(stepId);
      });
    },
    sweep(tx, liveApps = []) {
      const steps = JSON.stringify([...liveApps]);
      tx.conn
        .prepare(
          `delete from tool_call_sealed_args where not exists (
            select 1 from tool_calls c join runs r on r.id = c.run_id
             where c.step_id = tool_call_sealed_args.step_id and ${KEEP})`,
        )
        .run(steps);
      if (memory.size === 0) return;
      const keep = tx.conn.prepare(
        `select 1 from tool_calls c join runs r on r.id = c.run_id where c.step_id = ? and ${KEEP}`,
      );
      for (const stepId of memory.keys()) {
        if (!keep.get(stepId, steps)) memory.delete(stepId);
      }
    },
  };
}
