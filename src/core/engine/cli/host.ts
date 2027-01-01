import type {
  InterruptReason,
  RuntimeCapabilities,
  RuntimeEvent,
} from '@koda/contracts/entities/runtime';
import type { ExternalRuntime, ExternalTurn, RuntimeHandle } from '../../runtimes';
import type { EngineRuns } from '../runs/create';
import type { CliDeps, CliLease } from './ports';
import type { Binding } from './state';

export type CliHost = Pick<EngineRuns, 'ctx' | 'registry' | 'transitions' | 'writer'> & {
  deps: CliDeps;
};
export type Compacted = Extract<RuntimeEvent, { type: 'compaction.completed' }>;
export interface Attempt {
  runId: string;
  stop: AbortController;
  messageId: string;
  turn?: ExternalTurn;
  started: boolean;
  interrupt?: InterruptReason;
  flush?: () => void;
  /** Writes the text that the redactor holds back. A plan stays the same block. */
  release?: () => void;
  steer?: Promise<void>;
}
export interface Instance extends Binding {
  owner: AbortController;
  live: Attempt | null;
  pid: number | null;
  runtime: ExternalRuntime;
  handle?: RuntimeHandle;
  lease: CliLease | null;
  caps: RuntimeCapabilities;
  compact?: { done(event: Compacted): void; abort(): void };
  opening?: Promise<void>;
  close?: Promise<void>;
}
export function key(s: { sessionId: string; agentId: string }) {
  return s.sessionId + '/' + s.agentId;
}
export function interrupt(s: Instance, reason: InterruptReason) {
  const attempt = s.live;
  if (!attempt || attempt.interrupt) return;
  attempt.interrupt = reason;
  if (s.handle && attempt.turn)
    void s.runtime.interrupt(s.handle, reason).catch(() => {
      s.owner.abort();
    });
  attempt.stop.abort(reason);
  if (!s.handle) s.owner.abort(reason);
}
