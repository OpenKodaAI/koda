import type { TaskEvent, TaskPriority } from '@/domain';
import { priorities } from './meta';

/** What a history entry says (L17 §5.7). The screen puts it in words. */
export type ParsedEvent =
  | { kind: 'comment'; text: string }
  | { kind: 'created'; source?: string }
  | { kind: 'title' }
  | { kind: 'status'; stateId: string }
  | { kind: 'assigned'; agentId: string }
  | { kind: 'priority'; priority: TaskPriority }
  | { kind: 'due'; at?: string }
  | { kind: 'labels'; added: string[]; removed: string[] }
  | { kind: 'run'; state: 'started' | 'finished' | 'failed' | 'stopped' }
  | { kind: 'branch'; name: string }
  | { kind: 'pull'; number: string }
  | { kind: 'resumed' }
  | { kind: 'routing-failed' }
  | { kind: 'external'; what: ExternalWhat; field?: string }
  /** A code this version does not know: a newer Core wrote it. */
  | { kind: 'unknown' };

const RUN_STATES = ['started', 'finished', 'failed', 'stopped'] as const;
const EXTERNAL = [
  'updated',
  'closed',
  'reopened',
  'deleted',
  'conflict',
  'pushed',
  'held',
  'linked',
  'unlinked',
] as const;
export type ExternalWhat = (typeof EXTERNAL)[number];

const oneOf = <T extends string>(list: readonly T[], value: string): T | undefined =>
  list.find((item) => item === value);

/** Text up to the first colon, and the rest: a value can hold colons of its own. */
function cut(text: string): [string, string] {
  const at = text.indexOf(':');
  return at < 0 ? [text, ''] : [text.slice(0, at), text.slice(at + 1)];
}

function labels(value: string): ParsedEvent {
  const parts = value.split(',').filter((part) => part.length > 1);
  const of = (sign: string) =>
    parts.filter((part) => part.startsWith(sign)).map((part) => part.slice(1));
  return { kind: 'labels', added: of('+'), removed: of('-') };
}

function run(value: string): ParsedEvent {
  const state = oneOf(RUN_STATES, cut(value)[0]);
  return state ? { kind: 'run', state } : { kind: 'unknown' };
}

function external(value: string): ParsedEvent {
  const [name, field] = cut(value);
  const what = oneOf(EXTERNAL, name);
  return what ? { kind: 'external', what, ...(field ? { field } : {}) } : { kind: 'unknown' };
}

const readers: Record<string, (value: string, event: Pick<TaskEvent, 'text'>) => ParsedEvent> = {
  comment: (_value, event) => ({ kind: 'comment', text: event.text }),
  created: (source) => ({ kind: 'created', ...(source ? { source } : {}) }),
  title: () => ({ kind: 'title' }),
  status: (stateId) => ({ kind: 'status', stateId }),
  assigned: (agentId) => ({ kind: 'assigned', agentId }),
  priority: (value) => {
    const priority = oneOf(priorities, value);
    return priority ? { kind: 'priority', priority } : { kind: 'unknown' };
  },
  due: (at) => ({ kind: 'due', ...(at ? { at } : {}) }),
  labels,
  run,
  branch: (name) => ({ kind: 'branch', name }),
  pr: (number) => ({ kind: 'pull', number }),
  resumed: () => ({ kind: 'resumed' }),
  'routing-failed': () => ({ kind: 'routing-failed' }),
  external,
};

/** Reads the code only: the text of a comment is never taken for one (R4147). */
export function parseEvent(event: Pick<TaskEvent, 'code' | 'text'>): ParsedEvent {
  const [name, value] = cut((event.code ?? '').replace(/^::/, ''));
  const read = Object.hasOwn(readers, name) ? readers[name] : undefined;
  return read ? read(value, event) : { kind: 'unknown' };
}
