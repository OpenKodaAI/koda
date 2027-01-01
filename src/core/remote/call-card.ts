import { withoutSecrets, type HiddenPart } from './card-text';

/** What the person reads about a call of a device before they say yes (L24 §3.4, L09 §5.8). */

export interface CardRow {
  readonly labelKey: string;
  readonly value: string;
}
export interface CardDeps {
  redact(text: string): string;
  /** The name of the thing that an id points at. */
  nameOf(id: string): string | undefined;
}

const MAX_ROWS = 14;
const MAX_VALUE = 600;
/** A `sensitive` procedure shows only these. What else came is named and not shown. */
const SHOWN: Readonly<Record<string, readonly string[]>> = {
  'knowledge.addRepo': ['agentId', 'source', 'ref'],
  'code.dispatchWorkflow': ['repoId', 'workflow', 'ref'],
  'eventSubscriptions.register': ['source', 'accountId', 'resource', 'registration'],
  'automations.runNow': ['id'],
  'code.createTerminal': ['repoId', 'worktreeId', 'cwd'],
  'code.restartTerminal': ['id'],
  'code.writeTerminal': ['id'],
};

/** JSON of a value, with every text in it as the person may read it, names of fields too. */
const jsonOf = (value: unknown, bare: (text: string) => string): string =>
  JSON.stringify(value, (_key, one: unknown) => {
    if (typeof one === 'string') return bare(one);
    if (typeof one !== 'object' || one === null || Array.isArray(one)) return one;
    const clean = new Map<string, unknown>();
    for (const [name, own] of Object.entries(one)) {
      let shown = bare(name);
      // Two addresses can look the same without their secret parts. Neither may disappear.
      while (clean.has(shown)) shown += '…';
      clean.set(shown, own);
    }
    return Object.fromEntries(clean);
  });

export function cardOf(
  call: { path: string; input: unknown; sensitive: boolean; device: string },
  deps: CardDeps,
): CardRow[] {
  const allowed = call.sensitive ? (SHOWN[call.path] ?? []) : undefined;
  const hidden: string[] = [];
  let shortened = false;
  /** `source (query, fragment)`: every part that is not as it came is named, never shown. */
  function clean(name: string, text: (bare: (part: string) => string) => string): string {
    const parts = new Set<HiddenPart>();
    const bare = text((part) => withoutSecrets(part, (kind) => parts.add(kind)));
    const shown = deps.redact(bare);
    if (shown !== bare) parts.add('secret');
    if (parts.size > 0) hidden.push(`${name} (${[...parts].join(', ')})`);
    return cut(shown);
  }
  const say = (value: unknown, bare: (text: string) => string): string => {
    if (typeof value !== 'string') return jsonOf(value, bare);
    const name = deps.nameOf(value);
    return name === undefined ? bare(value) : `${name} (${value})`;
  };
  const cut = (text: string): string => {
    if (text.length <= MAX_VALUE) return text;
    shortened = true;
    return `${text.slice(0, MAX_VALUE)}…`;
  };
  const fields = Object.entries(typeof call.input === 'object' && call.input ? call.input : {});
  const inputs: CardRow[] = [];
  for (const [name, value] of fields) {
    if (value === undefined || name === 'idempotencyKey') continue;
    if (allowed && !allowed.includes(name)) hidden.push(name);
    else if (inputs.length >= MAX_ROWS) hidden.push(name);
    else
      inputs.push(
        row(
          'input',
          clean(name, (bare) => `${name}: ${say(value, bare)}`),
        ),
      );
  }
  const device = clean('device', () => call.device);
  return [
    row('device', device),
    row('action', call.path),
    ...inputs,
    ...(hidden.length > 0 ? [row('hidden', cut(hidden.join(', ')))] : []),
    ...(shortened ? [row('truncated', 'true')] : []),
  ];
}

/** Literals, so the check of message keys finds them. */
const LABELS = {
  device: 'approval.remote.device',
  action: 'approval.remote.action',
  input: 'approval.remote.input',
  bytes: 'approval.remote.bytes',
  hidden: 'approval.remote.hidden',
  truncated: 'approval.remote.truncated',
} as const;
export const row = (label: keyof typeof LABELS, value: string): CardRow => ({
  labelKey: LABELS[label],
  value,
});
