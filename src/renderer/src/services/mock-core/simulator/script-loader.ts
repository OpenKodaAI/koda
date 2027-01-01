import type { KodaErrorCode } from '@koda/contracts/errors';
import { fail, record, str } from '../kernel';
import type { ScriptItem, ScriptTurn } from './scripts';

type Row = Record<string, unknown>;
const ERRORS = {
  auth: 'provider.auth_failed',
  network: 'provider.unreachable',
  timeout: 'provider.timeout',
  overloaded: 'provider.overloaded',
  rate_limit: 'provider.rate_limited',
  billing: 'provider.billing',
  context_length: 'provider.context_overflow',
} as const satisfies Record<string, KodaErrorCode>;

function check(condition: boolean): asserts condition {
  if (!condition) fail('rpc.invalid_input', 'invalid fake model script');
}

function fields(value: unknown, keys: string[]): Row {
  check(typeof value === 'object' && value !== null && !Array.isArray(value));
  check(Object.keys(value).every((key) => keys.includes(key)));
  return record(value);
}

function count(value: unknown, integer = true) {
  check(typeof value === 'number' && Number.isFinite(value) && value >= 0);
  check(!integer || Number.isSafeInteger(value));
  return value;
}

function errorCode(value: unknown) {
  const row = record(value);
  const kind = str(row, 'kind');
  check(Object.hasOwn(ERRORS, kind));
  fields(value, kind === 'rate_limit' ? ['kind', 'retryAfterS'] : ['kind']);
  if (kind === 'rate_limit') count(row.retryAfterS, false);
  return ERRORS[kind as keyof typeof ERRORS];
}

function usage(value: unknown) {
  const row = fields(value, ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning', 'costUsd']);
  for (const [key, number] of Object.entries(row)) count(number, key !== 'costUsd');
  return {
    input: count(row.input),
    output: count(row.output),
    cacheRead: count(row.cacheRead ?? 0),
    cacheWrite: count(row.cacheWrite ?? 0),
    ...(row.costUsd === undefined ? {} : { costUsd: count(row.costUsd, false) }),
  };
}

/** The web player's deterministic estimator for text without reported counts. */
const estimateTokens = (chars: number) => Math.ceil(chars / 4);

function textItem(item: Row) {
  fields(item, ['text', 'chunkSize', 'tokensPerSecond', 'delayMs']);
  const text = str(item, 'text');
  const chunkSize = item.chunkSize === undefined ? Math.max(1, text.length) : count(item.chunkSize);
  check(chunkSize > 0);
  const rate = item.tokensPerSecond === undefined ? 0 : count(item.tokensPerSecond, false);
  return { text, chunkSize, tokenMs: rate ? Math.round(1000 / rate) : 0 };
}

function toolItem(item: Row) {
  fields(item, ['toolCall', 'delayMs']);
  const tool = fields(item.toolCall, ['name', 'args', 'id']);
  const name = str(tool, 'name');
  check(name.length > 0 && Object.hasOwn(tool, 'args'));
  if (tool.id !== undefined) str(tool, 'id');
  return { toolCall: { name, args: record(tool.args) } };
}

function parseItem(value: unknown) {
  const row = record(value);
  if ('abortAfterChunks' in row) {
    fields(value, ['abortAfterChunks']);
    return { limit: count(row.abortAfterChunks) };
  }
  const delayMs = row.delayMs === undefined ? 0 : count(row.delayMs);
  if ('text' in row) return { ...textItem(row), delayMs };
  if ('toolCall' in row) return { ...toolItem(row), delayMs };
  fields(value, ['reasoning', 'delayMs']);
  return { reasoningChars: str(row, 'reasoning').length, delayMs };
}

/** L28 §5.2. Validate even items beyond a drop. Hidden reasoning counts as one delta. */
function streamOf(value: unknown) {
  check(Array.isArray(value));
  const stream: ScriptItem[] = [];
  let limit = Infinity;
  let chunks = 0;
  let chars = 0;
  let aborted = false;
  for (const valueItem of value) {
    const item = parseItem(valueItem);
    if (aborted) continue;
    if (item.limit !== undefined) limit = item.limit;
    else if (item.reasoningChars !== undefined) {
      chunks++;
      chars += item.reasoningChars;
    } else if ('toolCall' in item) stream.push(item);
    else {
      const text = item.text.slice(0, (limit - chunks) * item.chunkSize);
      chunks += Math.max(1, Math.ceil(text.length / item.chunkSize));
      chars += text.length;
      stream.push({ ...item, text });
    }
    aborted = chunks >= limit;
  }
  return { stream, chars, aborted, started: chunks > 0 || stream.length > 0 };
}

function conditions(value: unknown) {
  const row = fields(value, ['lastUserIncludes', 'toolResultFor', 'systemIncludes']);
  for (const key of Object.keys(row)) str(row, key);
  return row as Partial<Record<'lastUserIncludes' | 'toolResultFor' | 'systemIncludes', string>>;
}

function reportedUsage(row: Row, aborted: boolean, started: boolean) {
  const measured = row.usage === undefined || row.usage === 'omit' ? undefined : usage(row.usage);
  const partial = row.usageOnAbort === undefined ? undefined : usage(row.usageOnAbort);
  if (!aborted) return measured;
  // A transport loss before the first model response is a rejection (L21 §5.8).
  return partial ?? (started ? undefined : { input: 0, output: 0 });
}

function turn(value: unknown) {
  const row = fields(value, [
    'when',
    'delayMs',
    'error',
    'stream',
    'usage',
    'usageOnAbort',
    'finish',
  ]);
  const when = conditions(row.when === undefined ? {} : row.when);
  const delayMs = row.delayMs === undefined ? 0 : count(row.delayMs);
  const finish = row.finish === undefined ? undefined : str(row, 'finish');
  if (finish !== undefined)
    check(['stop', 'tool-calls', 'length', 'content-filter'].includes(finish));
  const { stream, chars, aborted, started } = streamOf(row.stream === undefined ? [] : row.stream);
  const measured = reportedUsage(row, aborted, started);
  const rejected = row.error === undefined ? undefined : errorCode(row.error);
  const failure: KodaErrorCode | undefined =
    rejected ??
    (aborted
      ? 'provider.unreachable'
      : finish === 'content-filter'
        ? 'provider.content_filtered'
        : undefined);
  const reported = rejected ? { input: 0, output: 0 } : measured;
  // Prompt size is known only after selecting the turn that matches this call.
  const step = (promptChars: number): ScriptTurn => ({
    stream: rejected ? [] : stream,
    usage: reported ?? {
      input: estimateTokens(promptChars),
      output: estimateTokens(chars),
      estimated: true,
    },
  });
  return { when, delayMs, step, failure, finish };
}

function decode(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    fail('rpc.invalid_input', 'script is not JSON');
  }
}

/** Renderer-safe JSON form of the L28 loader. Only the test target includes this module. */
export function loadScript(value: unknown) {
  const row = fields(typeof value === 'string' ? decode(value) : value, ['strict', 'turns']);
  check(row.strict === undefined || typeof row.strict === 'boolean');
  check(Array.isArray(row.turns) && row.turns.length <= 1_000);
  return { strict: row.strict !== false, turns: row.turns.map(turn) };
}
