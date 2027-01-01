import { createHash } from 'node:crypto';
import * as z from 'zod';
import { PermissionModeSchema } from '@koda/contracts/entities/common';
import type { InstructionSource } from '@koda/contracts/entities/session';
import type { Principal } from '@koda/contracts/principal';
import { PrincipalSchema } from '@koda/contracts/schemas/principal';
import { minMode } from '../../guardrails';
import type { RoutineCaller, RunRequest } from './ports';
import { readPointer } from './filter';
import type { AutomationRow, RunRow } from './rows';

/**
 * The table of L18 §5.9 and the thread keys of §5.8, in one place (R4126): who an automation run
 * answers for, whose words it follows and which conversation it may read.
 */

/** With room for the account before it: the engine takes 1,024 characters. */
const THREAD_MAX = 900;

/** What a trigger brought: its JSON and, for an event, the account and thread it happened in. */
export interface Payload {
  value: unknown;
  accountId?: string;
  thread?: string;
  title?: string;
  url?: string;
  author?: string;
}

const optional = z.string().optional().catch(undefined);
/** What the intake stores of an event (§5.7.4). Every other stored payload has a `value`. */
const EnvelopeSchema = z.looseObject({
  source: z.string(),
  event: z.string(),
  accountId: optional,
  thread: optional,
  title: optional,
  url: optional,
  actor: z.looseObject({ name: optional }).nullish().catch(null),
});

export function readPayload(json: string): Payload {
  const stored: unknown = JSON.parse(json);
  const envelope = EnvelopeSchema.safeParse(stored);
  if (!envelope.success || 'value' in envelope.data) return stored as Payload;
  const { accountId, thread, title, url, actor } = envelope.data;
  const author = actor?.name;
  return {
    value: stored,
    ...(accountId === undefined ? {} : { accountId }),
    ...(thread === undefined ? {} : { thread }),
    ...(title === undefined ? {} : { title }),
    ...(url === undefined ? {} : { url }),
    ...(author === undefined ? {} : { author }),
  };
}

export type Identity = Pick<
  RunRequest,
  'trigger' | 'principal' | 'instructionSource' | 'modeCap' | 'chainDepth' | 'taint' | 'threadId'
>;

/** `manual:<arn>:<principal>`: the caller has to survive a restart, and no column holds it. */
export const callerRef = (runId: string, principal: Principal) => `manual:${runId}:${principal}`;

/** `called:<arn>:<run>:<mode>:<0|1>`: what a routine started by a run takes over from it. */
export const calledRef = (runId: string, caller: Omit<RoutineCaller, 'chainDepth'>) =>
  `called:${runId}:${caller.runId}:${caller.mode}:${caller.tainted ? '1' : '0'}`;

function callerOf(run: RunRow): Omit<RoutineCaller, 'chainDepth'> | null {
  if (run.cause !== 'manual' || !run.trigger_ref?.startsWith('called:')) return null;
  const [, , runId = '', mode, tainted] = run.trigger_ref.split(':');
  // A line that cannot be read keeps the strictest answer.
  return {
    runId,
    mode: PermissionModeSchema.safeParse(mode).data ?? 'plan',
    tainted: tainted !== '0',
  };
}

function principalOf(automation: AutomationRow, run: RunRow): Principal {
  if (callerOf(run))
    return automation.agent_id === null ? 'system' : `agent:${automation.agent_id}`;
  switch (run.cause) {
    case 'webhook':
      return `webhook:${automation.id}`;
    case 'manual':
    case 'test': {
      const caller = run.trigger_ref?.split(':').slice(2).join(':');
      return PrincipalSchema.safeParse(caller).data ?? 'system';
    }
    default:
      return 'system';
  }
}

/** Percent-encoded, so no value can pass for another part of the key. A long one is hashed. */
function encoded(value: unknown): string | null {
  if ((typeof value !== 'string' && typeof value !== 'number') || value === '') return null;
  const text = String(value).replace(/[^A-Za-z0-9._~-]/gu, (char) =>
    [...Buffer.from(char)].map((byte) => `%${byte.toString(16).padStart(2, '0')}`).join(''),
  );
  return text.length <= THREAD_MAX
    ? text
    : `sha256.${createHash('sha256').update(text).digest('hex')}`;
}

function threadOf(automation: AutomationRow, run: RunRow, payload: Payload): string | null {
  const { accountId, thread } = payload;
  if (accountId !== undefined && thread !== undefined) {
    const id = encoded(thread);
    if (id !== null) return `${accountId}:${id}`;
  }
  if (automation.thread_path !== null) {
    const id = encoded(readPointer(payload.value, automation.thread_path));
    if (id !== null) return `path:${id}`;
  }
  return run.cause === 'manual' || run.cause === 'test' ? 'test' : null;
}

export function identityOf(
  automation: AutomationRow,
  run: RunRow,
  payload: Payload | null,
  handoffTainted: boolean,
): Identity {
  const external = automation.payload_is_request === 1 && payload !== null;
  const byAgent = automation.author_kind === 'agent';
  const caller = callerOf(run);
  const instructionSource: InstructionSource = external
    ? 'external'
    : byAgent || caller
      ? 'agent'
      : 'owner';
  const taint = [
    ...(payload ? [`payload:${run.id}`] : []),
    ...(byAgent ? [`routine:${automation.id}`] : []),
    ...(caller?.tainted ? [`caller:${caller.runId}`] : []),
    ...(handoffTainted ? [`handoff:${automation.id}`] : []),
  ];
  return {
    trigger: automation.owner_kind === 'agent' ? 'routine' : 'automation',
    principal: principalOf(automation, run),
    instructionSource,
    modeCap: caller
      ? minMode(caller.mode, automation.origin_mode_cap ?? caller.mode)
      : automation.origin_mode_cap,
    chainDepth: run.chain_depth,
    taint,
    threadId: external ? threadOf(automation, run, payload) : null,
  };
}
