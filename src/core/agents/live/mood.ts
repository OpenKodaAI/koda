import type { AgentMood } from '@koda/contracts/views/agent';
import type { RunLiveFacts } from '@koda/contracts/entities/session';
import type { KeyText } from '@koda/contracts/text';

/**
 * L10 §5.6.1 mood and §5.6.2 activity line, as pure functions of the run facts (L06 §5.14). The
 * first matching row wins; rows 7 and 8 expire by timer, scheduled by the caller from `expiresIn`.
 */

/** §5.6.1 row 8: a `success` mood lasts this long after a completed run. */
export const SUCCESS_MS = 8_000;
/** §5.6.1 row 7: an `error` mood lasts this long after a failed run (or until its item is read). */
export const ERROR_MS = 10 * 60_000;

const WORKING = new Set<string>(['running', 'waiting_approval', 'waiting_input']);
const WAITING = new Set<string>(['waiting_approval', 'waiting_input']);
const TERMINAL = new Set<string>(['completed', 'failed', 'cancelled']);
const PARKED = new Set<string>(['held', 'paused']);

export interface MoodInput {
  paused: boolean;
  facts: readonly RunLiveFacts[];
  now: number;
  /** §5.6.1 row 7: is the inbox item of this failed run still unread? */
  failureUnread(runId: string): boolean;
}

export interface MoodResult {
  mood: AgentMood;
  /** The run the activity line describes (§5.6.2: same priority as the mood). */
  run: RunLiveFacts | null;
  /** Ms until the mood must be re-evaluated by timer (rows 7 and 8), else null. */
  expiresIn: number | null;
}

function endedWithin(
  fact: RunLiveFacts,
  state: string,
  now: number,
  window: number,
): number | null {
  if (fact.state !== state || fact.endedAt === null) return null;
  const left = Date.parse(fact.endedAt) + window - now;
  return left > 0 ? left : null;
}

export function moodOf(input: MoodInput): MoodResult {
  const { facts, now } = input;
  const live = facts.filter((f) => !TERMINAL.has(f.state));
  const pick = (mood: AgentMood, run: RunLiveFacts | null): MoodResult => ({
    mood,
    run,
    expiresIn: null,
  });
  if (input.paused) return pick('sleeping', null);
  const waiting = live.find((f) => WAITING.has(f.state));
  if (waiting) return pick('waiting', waiting);
  const speaking = live.find((f) => f.state === 'running' && f.streamingText);
  if (speaking) return pick('speaking', speaking);
  const tool = live.find((f) => f.state === 'running' && f.openStep === 'tool');
  if (tool) return pick('working', tool);
  const thinking = live.find((f) => f.state === 'running');
  if (thinking) return pick('thinking', thinking);
  if (live.length > 0 && live.every((f) => PARKED.has(f.state))) return pick('sleeping', null);
  for (const fact of facts) {
    const left = endedWithin(fact, 'failed', now, ERROR_MS);
    if (left !== null && input.failureUnread(fact.runId)) {
      return { mood: 'error', run: null, expiresIn: left };
    }
  }
  for (const fact of facts) {
    const left = endedWithin(fact, 'completed', now, SUCCESS_MS);
    if (left !== null) return { mood: 'success', run: null, expiresIn: left };
  }
  return pick('idle', null);
}

/** `workingCount` (§5.6): runs `running` or waiting; queued, held and paused runs are excluded. */
export function workingCount(facts: readonly RunLiveFacts[]): number {
  return facts.filter((f) => WORKING.has(f.state)).length;
}

/** §5.6.2: the activity line of the run the mood chose, `null` when idle. */
export function activityOf(
  mood: AgentMood,
  run: RunLiveFacts | null,
  title: (conversationId: string) => string,
): KeyText | null {
  if (!run) return null;
  switch (mood) {
    case 'waiting':
      return (
        run.request ?? {
          key: 'agent.activity.waiting',
          params: { title: title(run.conversationId) },
        }
      );
    case 'speaking':
      return {
        key: 'agent.activity.replying',
        params: { conversation: title(run.conversationId) },
      };
    case 'working':
      return run.activity;
    case 'thinking':
      return {
        key: 'agent.activity.thinking',
        params: { conversation: title(run.conversationId) },
      };
    default:
      return null;
  }
}

/** The activity line of one run (L22 `running[]`): what that run is doing now. */
export function runActivityOf(
  run: RunLiveFacts,
  title: (conversationId: string) => string,
): KeyText {
  const conversation = title(run.conversationId);
  if (run.streamingText) return { key: 'agent.activity.replying', params: { conversation } };
  if (run.openStep === 'tool' && run.activity) return run.activity;
  return { key: 'agent.activity.thinking', params: { conversation } };
}
