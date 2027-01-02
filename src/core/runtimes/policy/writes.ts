import type { Db } from '../../db';
import type { Taint } from '../../guardrails';
import { KodaError } from '../../kernel';
import type { ExternalStart, ExternalTurn } from '../ports';

type Write = { start: ExternalStart; pid: number; paths: string[]; tainted: boolean };
interface Deps {
  db: Db;
  taint: Taint;
  assertActive(start: ExternalStart, turn: ExternalTurn, pid: number, signal: AbortSignal): void;
}

/** Writes that Koda allowed to a CLI, until the CLI says that they are done (L05 §5.6). */
export function runtimeWrites({ db, taint, assertActive }: Deps) {
  const writes = new WeakMap<ExternalTurn, Map<string, Write>>();
  return {
    track(turn: ExternalTurn, callId: string, write: Write) {
      if (!write.paths.length) return;
      const pending = writes.get(turn) ?? new Map<string, Write>();
      // One call can ask more than once: for each file, or again after its first try failed.
      const prior = pending.get(callId);
      pending.set(callId, {
        ...write,
        paths: [...new Set([...(prior?.paths ?? []), ...write.paths])],
        tainted: write.tainted || !!prior?.tainted,
      });
      writes.set(turn, pending);
    },
    async finished(start: ExternalStart, turn: ExternalTurn, callId: string, ok = true) {
      const pending = writes.get(turn);
      const write = pending?.get(callId);
      if (!write || write.start !== start) return;
      pending?.delete(callId);
      if (!ok) return;
      if (!write.tainted && taint.state(start.sessionId) !== 'tainted') return;
      for (const path of write.paths) {
        assertActive(start, turn, write.pid, turn.signal);
        if ((await start.workspace.realpath(path)) !== path)
          throw new KodaError('runtime.blocked_by_policy');
        const file = await start.workspace.read(path);
        if (!file) continue;
        assertActive(start, turn, write.pid, turn.signal);
        db.write((tx) =>
          taint.markFile(
            {
              path,
              hostId: start.hostId,
              sha256: file.sha256,
              sessionId: start.sessionId,
              runId: turn.runId,
            },
            tx,
          ),
        );
      }
    },
  };
}
