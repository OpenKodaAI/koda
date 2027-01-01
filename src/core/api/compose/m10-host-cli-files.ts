import type { HostDriver } from '../../hosts';
import type { CliLease } from '../../engine';
import { isKodaError, KodaError } from '../../kernel';
import { rulesOf, type Workspace } from '../../workspace';
import type { turnInputs } from './m6-runtime-files-input';
import type { RuntimeFileRequest } from './m6-runtime-files-scope';
import type { M3Area } from './m3';
import type { HostWorkspaceOptions } from './m10-workspaces';
import { trackHostChanges } from './taint-writes';
import type { Kernel } from './types';

/**
 * The files around a turn of an agent CLI on an SSH host (L05 §5.14.7). Attachments are written into
 * the temporary folder of the run, and what the CLI wrote in a tainted session is marked. It has no
 * skills there, no checkpoints of its own edits and no list of changed files.
 */

export interface HostCliRequest extends RuntimeFileRequest {
  runId: string;
  tempDir: string;
}
interface Turn {
  request: HostCliRequest;
  runId: string;
  process?: { id: string; driver: HostDriver };
}
export interface HostCliFilesDeps {
  m3: Pick<M3Area, 'guardrails'>;
  /** The attachments of a turn, checked as for a CLI of this computer. */
  inputs: ReturnType<typeof turnInputs>;
}

const refused = () => new KodaError('guardrail.denied');

export function hostCliFiles(k: Kernel, deps: HostCliFilesDeps) {
  const { guardrails } = deps.m3;
  const turns = new WeakMap<Workspace, Turn>();
  const pin = k.db.conn.prepare(`select 1 from runtime_sessions where session_id = ?
    and agent_id = ? and runtime = ? and cwd = ? and host_id = ? and state != 'lost'`);

  function belongs(request: HostCliRequest): boolean {
    const { sessionId, agentId, conversationId, target } = request;
    if (k.config.safeMode) return false;
    const facts = guardrails.runs.forSession(sessionId, agentId);
    return (
      !!facts?.agentMacValid &&
      facts.conversationId === conversationId &&
      facts.hostId === target.hostId &&
      request.valid()
    );
  }
  function runs(request: HostCliRequest, runId: string): boolean {
    const { sessionId, agentId, target, cwd, external } = request;
    const facts = guardrails.runs.forRun(runId);
    const root = guardrails.scope(runId, sessionId, agentId)?.cwd;
    return (
      !!facts?.agentMacValid &&
      facts.hostId === target.hostId &&
      facts.runtime === target.runtime &&
      (facts.instructionSource === 'external') === external &&
      // The rules write a path of Windows with slashes.
      root !== undefined &&
      rulesOf(cwd).normalize(root) === cwd &&
      !!pin.get(sessionId, agentId, target.runtime, cwd, target.hostId)
    );
  }
  /** Marks what a CLI wrote so far. The host is asked only when a mark can change. */
  async function look({ request, runId, process: at }: Turn, driver = at?.driver) {
    const { hostId } = request.target;
    if (!at || !driver || !hostId) return;
    await trackHostChanges(k, guardrails, { runId, hostId }, () => driver.boxes.changed(at.id));
  }

  return {
    lease(request: HostCliRequest): CliLease {
      const { workspace, cwd, tempDir } = request;
      const outputDir = guardrails.runs.forRun(request.runId)?.outputDir;
      if (!outputDir || !belongs(request)) throw refused();
      const turn: Turn = { request, runId: request.runId };
      turns.set(workspace, turn);
      let current: string | undefined;
      let released = false;
      let paths: readonly string[] = [];
      const valid = () =>
        !released &&
        belongs(request) &&
        (current === undefined || runs({ ...request, runId: current }, current));
      const check = (signal: AbortSignal) => {
        if (signal.aborted) throw new KodaError('rpc.cancelled');
        if (!valid()) throw refused();
      };
      return {
        cwd,
        outputDir,
        workspace,
        valid,
        attachments: () => paths,
        async beforeTurn(runId, signal) {
          if (current !== undefined) throw refused();
          current = runId;
          turn.runId = runId;
          check(signal);
          const { items, verify } = await deps.inputs.prepare(request, runId, signal, () =>
            check(signal),
          );
          const { join } = rulesOf(tempDir);
          const folder = join(tempDir, `files-${runId}`);
          const written: string[] = [];
          if (items.length > 0) await workspace.mkdir(folder);
          for (const { name, bytes } of items) {
            const path = join(folder, name);
            await workspace.write(path, bytes, 0o600);
            written.push(path);
          }
          verify();
          paths = written;
        },
        async afterTurn(runId) {
          if (current !== runId) return;
          current = undefined;
          paths = [];
          deps.inputs.end(runId);
          await look(turn).catch((error: unknown) => {
            // The host went away in the turn, or the program has ended and was looked at then.
            if (isKodaError(error) && error.code === 'host.offline') return;
            if (turn.process) throw error;
          });
        },
        release() {
          released = true;
          return Promise.resolve();
        },
      };
    },
    /** For the start of a CLI: the folders that it may write to, and the look at its end. */
    wroteBy(
      workspace: Workspace,
      id: string,
      driver: HostDriver,
    ): NonNullable<HostWorkspaceOptions['program']>['writes'] {
      const turn = turns.get(workspace);
      if (!turn) return undefined;
      turn.process = { id, driver };
      const { writeRoots = [], tempDir } = turn.request;
      return {
        roots: [...writeRoots, tempDir],
        quiet: [rulesOf(tempDir).join(tempDir, 'cache')],
        async ended(now) {
          try {
            await look(turn, now);
          } finally {
            delete turn.process;
          }
        },
      };
    },
  };
}
export type HostCliFiles = ReturnType<typeof hostCliFiles>;
