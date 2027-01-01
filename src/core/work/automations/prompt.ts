import { toIso } from '../../kernel';
import type { AutomationEngine, AutomationsDeps } from './ports';
import type { Payload } from './identity';
import type { AutomationRow, Conn, RunRow } from './rows';
import { zoneOf } from './zone';

/** The instruction a run starts from (L18 §5.8): the prompt, its variables and the last notes. */

const LIMITS = { event: 16_000, precheck: 8_000, handoff: 8_000, field: 500 } as const;
export const NEVER_RAN = 'automation.never_ran';

export interface Handoff {
  runId: string;
  summary: string;
  notes: string;
  tainted: boolean;
}

/** The newest run whose result the next one may read (automations #12). */
export function handoffOf(
  conn: Conn,
  automation: AutomationRow,
  engine: Pick<AutomationEngine, 'final' | 'handedOver'>,
): Handoff | null {
  const row = conn
    .prepare<[string, number], RunRow>(
      `select * from automation_runs
        where automation_id = ? and created_at >= ? and cause != 'test' and dup_of_run_id is null
          and (status in ('success', 'failed') or skip_reason = 'no-update')
        order by created_at desc, id desc limit 1`,
    )
    .get(automation.id, automation.handoff_after ?? 0);
  if (!row) {
    const before = engine.handedOver?.(automation.id);
    return before?.text ? { runId: '', summary: '', notes: before.text, ...before } : null;
  }
  return {
    runId: row.id,
    summary: row.summary ?? '',
    notes: (row.run_id === null ? null : engine.final(row.run_id))?.text ?? '',
    tainted: row.tainted === 1,
  };
}

const NESTED = ['issue', 'pull_request', 'merge_request', 'object_attributes', 'data', 'object'];
const NAMES = {
  title: ['title', 'subject', 'name'],
  url: ['html_url', 'web_url', 'url', 'permalink'],
  author: ['author', 'user', 'sender', 'actor'],
} as const;

function textOf(value: unknown): string | undefined {
  if (typeof value === 'string' && value !== '') return value;
  if (typeof value !== 'object' || value === null) return undefined;
  for (const key of ['login', 'username', 'name', 'email']) {
    const part = (value as Record<string, unknown>)[key];
    if (typeof part === 'string') return part;
  }
  return undefined;
}

/** An event names these itself. A webhook body is searched where its vendor usually puts them. */
function field(payload: Payload, name: keyof typeof NAMES): string {
  const named = payload[name];
  if (named !== undefined) return named;
  const root = payload.value;
  if (typeof root !== 'object' || root === null) return '';
  const inner = NESTED.map((key) => (root as Record<string, unknown>)[key]);
  for (const place of [...inner, root]) {
    if (typeof place !== 'object' || place === null) continue;
    for (const key of NAMES[name]) {
      const text = textOf((place as Record<string, unknown>)[key]);
      if (text !== undefined) return text;
    }
  }
  return '';
}

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const end = /[\uD800-\uDBFF]/.test(text.charAt(max - 1)) ? max - 1 : max;
  return `${text.slice(0, end)}\n[...]`;
}

export interface PromptInput {
  automation: AutomationRow;
  payload: Payload | null;
  /** Another stranger's thread never sees the last result (core3#4). */
  external: boolean;
  handoff: Handoff | null;
  precheck: string;
}

export function expandPrompt(
  deps: Pick<AutomationsDeps, 'clock' | 'untrusted'>,
  { automation, payload, external, handoff, precheck }: PromptInput,
): string {
  const source = `automation:${automation.id}`;
  const wall = toIso(zoneOf(automation.tz ?? deps.clock.zone()).wall(deps.clock.now()));
  const quoted = (text: string, max: number) =>
    text === '' ? '' : deps.untrusted(clip(text, max), source);
  const event = () => (payload ? quoted(JSON.stringify(payload.value, null, 2), LIMITS.event) : '');
  const named = (name: keyof typeof NAMES) =>
    payload ? quoted(field(payload, name), LIMITS.field) : '';
  const values: Record<string, () => string> = {
    date: () => wall.slice(0, 10),
    time: () => wall.slice(11, 16),
    last_run: () => (handoff ? quoted(handoff.summary, LIMITS.field) || NEVER_RAN : NEVER_RAN),
    event,
    'event.title': () => named('title'),
    'event.url': () => named('url'),
    'event.author': () => named('author'),
    precheck: () => quoted(precheck, LIMITS.precheck),
  };
  let usesEvent = false;
  // One pass: a value that spells a variable stays as it is.
  const expanded = automation.prompt.replace(
    /\{\{\s*([a-z_]+(?:\.[a-z]+)?)\s*\}\}/g,
    (whole, name: string) => {
      const value = Object.hasOwn(values, name) ? values[name] : undefined;
      if (!value) return whole;
      usesEvent ||= name.startsWith('event');
      return value();
    },
  );
  // Next to a stranger's request, text that an agent wrote is no instruction either (work4#1).
  const instruction =
    external && automation.author_kind === 'agent' ? deps.untrusted(expanded, source) : expanded;
  const parts = [instruction];
  if (external && !usesEvent) parts.push(event());
  if (handoff) {
    const notes = clip(
      [handoff.summary, handoff.notes].filter(Boolean).join('\n\n'),
      LIMITS.handoff,
    );
    if (notes !== '')
      parts.push(
        `Notes from the previous run of this automation:\n${deps.untrusted(notes, `run:${handoff.runId}`)}`,
      );
  }
  return parts.filter((part) => part !== '').join('\n\n');
}
