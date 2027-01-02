import type { RuntimeEvent } from '@koda/contracts/entities/runtime';
import type { ProcessHandle } from '../../workspace';
import type { ExternalStart } from '../ports';
import type { AdapterDeps, AdapterLaunch } from './ports';
export type Stop = Extract<RuntimeEvent, { type: 'turn.completed' }>['stopReason'];
export interface Protocol {
  id: string;
  send(message: string): Promise<void>;
  interrupt(): Promise<void>;
  steer?(message: string): Promise<void>;
  compact?(): Promise<void>;
  close(): Promise<void>;
}
export interface Channel {
  start: ExternalStart;
  launch: AdapterLaunch;
  deps: AdapterDeps;
  proc: ProcessHandle;
  oneShot: boolean;
  id: string | null;
  readonly interrupted: boolean;
  emit(event: RuntimeEvent): void;
  report(raw: unknown): void;
  complete(reason: Stop): void;
  fail(): void;
  /** `signal` ends a question that the CLI no longer waits for. */
  permit(id: string, tool: string, input: unknown, signal?: AbortSignal): Promise<boolean>;
  client(id: string, tool: string, input: unknown, signal?: AbortSignal): Promise<unknown>;
}
