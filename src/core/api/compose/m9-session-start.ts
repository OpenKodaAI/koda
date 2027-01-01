import type { StartApproval } from '../../computer';
import { writePersistently } from '../../db';
import { KodaError } from '../../kernel';
import type { M3Area } from './m3';
import { startSubject, type SessionRuns } from './m9-session-runs';
import type { RunnerArea } from './runner';
import type { Kernel } from './types';

/** What the agent may not do. The screen cannot enforce it, so the person reads it (L23 §5.5). */
const FLAGS = [
  ['send', 'flag_send'],
  ['spend', 'flag_spend'],
  ['delete', 'flag_delete'],
  ['publish', 'flag_publish'],
] as const;

export interface StartApprovalDeps {
  m3: Pick<M3Area, 'guardrails' | 'safety'>;
  runner: { driver: Pick<RunnerArea['driver'], 'messageOf' | 'untilRunning'> };
  runs: SessionRuns;
}

/**
 * The question before a desktop session (L23 §5.5). It is asked in every mode, no rule and no
 * earlier answer replaces it, and only the person at this computer answers it.
 */
export function createStartApproval(k: Kernel, deps: StartApprovalDeps): StartApproval {
  const { approvals } = deps.m3.safety;
  const { runs } = deps;
  const read = k.db.conn.prepare<[string], { state: string; answer: string | null }>(
    'SELECT state, answer FROM approvals WHERE id = ?',
  );

  const nameOf = k.db.conn.prepare<[string], string>('SELECT name FROM hosts WHERE id = ?').pluck();

  function settled(id: string, signal: AbortSignal): Promise<'allowed' | 'denied' | 'expired'> {
    return new Promise((resolve, reject) => {
      const end = () => {
        off();
        signal.removeEventListener('abort', stop);
      };
      const check = () => {
        if (!k.db.conn.open) return;
        const row = read.get(id);
        if (row?.state === 'pending') return;
        end();
        if (row?.state === 'expired') resolve('expired');
        else resolve(row?.answer === 'allow-once' ? 'allowed' : 'denied');
      };
      const stop = () => {
        end();
        // A throw in the listener of a signal ends the Core, and the caller waits for the answer.
        writePersistently(k, 'a question that nobody waits for', () => {
          if (k.db.conn.open) k.db.write((tx) => approvals.withdraw(tx, id));
        });
        k.db.whenIdle(() => reject(new KodaError('rpc.cancelled')));
      };
      const off = k.bus.on('feed.appended', () => k.db.whenIdle(check));
      if (signal.aborted) return stop();
      signal.addEventListener('abort', stop, { once: true });
      check();
    });
  }

  return {
    async ask({ actor, computerSessionId, asksEveryAction, signal }) {
      const { runId } = actor;
      if (signal.aborted) throw new KodaError('rpc.cancelled');
      const flags = deps.m3.guardrails.runs.forRun(runId)?.flags;
      const row = (labelKey: string, value = 'true') => ({ labelKey, value });
      // The screen of a host: the Core of that host asks, or this one for a host without a Core.
      const host = actor.hostId === null ? undefined : nameOf.get(actor.hostId);
      const there = actor.hostId !== null || k.config.hostNamespace !== undefined;
      const messageId = deps.runner.driver.messageOf(runId);
      const id = k.db.write((tx) => {
        const raised = approvals.raise(
          {
            kind: 'tool',
            runId,
            stepId: null,
            toolName: 'computer',
            answerableBy: 'local-desktop',
            options: ['allow-once', 'deny'],
            alwaysOffered: false,
            reasonCodes: FLAGS.flatMap(([flag, code]) => (flags?.[flag] === true ? [] : [code])),
            details: {
              rows: [
                ...(host === undefined ? [] : [row('guardrails.detail.host', host)]),
                row(`computer.desktop.start_warning${there ? '_host' : ''}`),
                ...(asksEveryAction ? [row('computer.desktop.start_asks_every_action')] : []),
              ],
              external: false,
              global: false,
            },
            subjectRef: startSubject(computerSessionId),
            ...(messageId ? { messageId } : {}),
          },
          tx,
        );
        runs.wait(runId, 'approval_requested', tx);
        return raised.approvalId;
      });
      const answer = await settled(id, signal);
      // The engine holds the run `approval-expired`.
      if (answer === 'expired') return answer;
      const state = await deps.runner.driver.untilRunning(runId, signal);
      if (state !== 'running') throw new KodaError('rpc.cancelled');
      runs.limits.enterRunning(runId);
      return answer;
    },
  };
}
