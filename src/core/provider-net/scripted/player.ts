import { createHash } from 'node:crypto';
import type { LanguageModel } from 'ai';
import type { Clock } from '../../kernel';
import { droppedStream, scriptedError, unscripted } from './errors';
import type { ScriptedScript, ScriptedTurn, ScriptedUsage } from './schema';

/**
 * The Core's scripted model player (R125; L28 §5.2 in a headless test Core). It replays a script in
 * the JSON form of `test/fake-model` as an AI SDK 7 language model, so provider-net's step stream
 * and the native runtime run unchanged: turns are consumed in order, or the first unused turn
 * whose `when` matches; `delayMs` and `tokensPerSecond` wait on the Core clock; scripted errors are
 * thrown in vendor shapes. Every call is recorded (JSON-safe) for `test.fakeModel.calls`. Compiled
 * into test builds only: nothing outside `__KODA_TEST_HOOKS__` branches reaches this module.
 */

type ModelV4 = Extract<LanguageModel, { specificationVersion: 'v4' }>;
type CallOptions = Parameters<ModelV4['doStream']>[0];
type StreamResult = Awaited<ReturnType<ModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;
type GenerateResult = Awaited<ReturnType<ModelV4['doGenerate']>>;
type Content = GenerateResult['content'][number];
type Message = CallOptions['prompt'][number];

/** What the player keeps per connection (shared with `registry.ts`). */
export interface PlayerState {
  script: ScriptedScript;
  used: Set<number>;
  calls: Record<string, unknown>[];
  aborts: { call: number; usage: ScriptedUsage | undefined }[];
}

export const MAX_RECORDED_CALLS = 1_000;

function textOf(message: Message): string {
  if (message.role === 'system') return message.content;
  return message.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
}

function lastUserText(prompt: CallOptions['prompt']): string {
  const last = prompt.filter((m) => m.role === 'user').at(-1);
  return last ? textOf(last) : '';
}

/** The most recent tool message holds a result of `tool`. */
function lastToolResultFor(prompt: CallOptions['prompt'], tool: string): boolean {
  const last = prompt.filter((m) => m.role === 'tool').at(-1);
  if (!last || last.role !== 'tool') return false;
  return last.content.some((part) => part.type === 'tool-result' && part.toolName === tool);
}

function matches(turn: ScriptedTurn, prompt: CallOptions['prompt']): boolean {
  const when = turn.when;
  if (!when) return true;
  if (when.lastUserIncludes !== undefined && !lastUserText(prompt).includes(when.lastUserIncludes))
    return false;
  if (when.toolResultFor !== undefined && !lastToolResultFor(prompt, when.toolResultFor))
    return false;
  if (when.systemIncludes !== undefined) {
    const system = prompt
      .filter((m) => m.role === 'system')
      .map(textOf)
      .join('\n');
    if (!system.includes(when.systemIncludes)) return false;
  }
  return true;
}

function usageOf(turn: ScriptedTurn): GenerateResult['usage'] {
  const u = turn.usage;
  if (u === undefined || u === 'omit') {
    const none = undefined;
    return {
      inputTokens: { total: none, noCache: none, cacheRead: none, cacheWrite: none },
      outputTokens: { total: none, text: none, reasoning: none },
    };
  }
  const cacheRead = u.cacheRead ?? 0;
  const cacheWrite = u.cacheWrite ?? 0;
  return {
    inputTokens: {
      total: u.input + cacheRead + cacheWrite,
      noCache: u.input,
      cacheRead,
      cacheWrite,
    },
    outputTokens: {
      total: u.output,
      text: u.output - (u.reasoning ?? 0),
      reasoning: u.reasoning ?? 0,
    },
  };
}

/** `costUsd` is reported the way a vendor reports a billed cost (OpenRouter's `usage.cost`). */
function metadataOf(turn: ScriptedTurn) {
  const u = turn.usage;
  if (u === undefined || u === 'omit' || u.costUsd === undefined) return undefined;
  return { openrouter: { usage: { cost: u.costUsd } } };
}

function finishOf(turn: ScriptedTurn): GenerateResult['finishReason'] {
  const hasTool = (turn.stream ?? []).some((i) => 'toolCall' in i);
  const unified = turn.finish ?? (hasTool ? 'tool-calls' : 'stop');
  return { unified, raw: unified };
}

type Step = { part: StreamPart } | { wait: number } | { fail: Error };

function chunksOf(text: string, size: number | undefined): string[] {
  if (size === undefined || text.length <= size) return [text];
  const out: string[] = [];
  for (let at = 0; at < text.length; at += size) out.push(text.slice(at, at + size));
  return out;
}

function stepsOf(turn: ScriptedTurn): Step[] {
  const steps: Step[] = [{ part: { type: 'stream-start', warnings: [] } }];
  let deltas = 0;
  let limit = Infinity;
  let calls = 0;
  const dropped = () => deltas >= limit;
  for (const [index, item] of (turn.stream ?? []).entries()) {
    const id = String(index);
    if ('delayMs' in item && item.delayMs) steps.push({ wait: item.delayMs });
    if ('abortAfterChunks' in item) {
      limit = item.abortAfterChunks;
    } else if ('text' in item) {
      steps.push({ part: { type: 'text-start', id } });
      for (const delta of chunksOf(item.text, item.chunkSize)) {
        if (dropped()) break;
        if (item.tokensPerSecond) steps.push({ wait: Math.round(1000 / item.tokensPerSecond) });
        steps.push({ part: { type: 'text-delta', id, delta } });
        deltas += 1;
      }
      if (!dropped()) steps.push({ part: { type: 'text-end', id } });
    } else if ('reasoning' in item) {
      steps.push({ part: { type: 'reasoning-start', id } });
      steps.push({ part: { type: 'reasoning-delta', id, delta: item.reasoning } });
      deltas += 1;
      if (!dropped()) steps.push({ part: { type: 'reasoning-end', id } });
    } else {
      calls += 1;
      steps.push({
        part: {
          type: 'tool-call',
          toolCallId: item.toolCall.id ?? `call_${calls}`,
          toolName: item.toolCall.name,
          input: JSON.stringify(item.toolCall.args ?? {}),
        },
      });
    }
    if (dropped()) return [...steps, { fail: droppedStream() }];
  }
  const metadata = metadataOf(turn);
  steps.push({
    part: {
      type: 'finish',
      usage: usageOf(turn),
      finishReason: finishOf(turn),
      ...(metadata ? { providerMetadata: metadata } : {}),
    },
  });
  return steps;
}

function contentOf(turn: ScriptedTurn): Content[] {
  const out: Content[] = [];
  let n = 0;
  for (const item of turn.stream ?? []) {
    if ('text' in item) out.push({ type: 'text', text: item.text });
    else if ('reasoning' in item) out.push({ type: 'reasoning', text: item.reasoning });
    else if ('toolCall' in item) {
      n += 1;
      out.push({
        type: 'tool-call',
        toolCallId: item.toolCall.id ?? `call_${n}`,
        toolName: item.toolCall.name,
        input: JSON.stringify(item.toolCall.args ?? {}),
      });
    }
  }
  return out;
}

/** A call as `test.fakeModel.calls` returns it: prompt, tools and options, media as size and digest. */
function recordOf(options: CallOptions): Record<string, unknown> {
  const { abortSignal: _signal, headers: _headers, ...rest } = options;
  const text = JSON.stringify(rest, (_key, value: unknown) =>
    value instanceof Uint8Array
      ? { bytes: value.byteLength, sha256: createHash('sha256').update(value).digest('hex') }
      : value,
  );
  return JSON.parse(text) as Record<string, unknown>;
}

function wait(clock: Clock, ms: number, signal: AbortSignal | undefined): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('aborted', 'AbortError'));
      return;
    }
    const cancel = clock.setTimer(ms, () => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    });
    function onAbort() {
      cancel();
      reject(new DOMException('aborted', 'AbortError'));
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function scriptedModel(
  state: PlayerState,
  slug: string,
  clock: Clock,
  provider: string,
): ModelV4 {
  async function take(options: CallOptions): Promise<{ turn: ScriptedTurn; index: number }> {
    if (state.calls.length < MAX_RECORDED_CALLS) state.calls.push(recordOf(options));
    const index = state.calls.length - 1;
    const at = state.script.turns.findIndex(
      (t, i) => !state.used.has(i) && matches(t, options.prompt),
    );
    const turn = at === -1 ? undefined : state.script.turns[at];
    if (!turn) {
      if (state.script.strict) throw unscripted();
      return { turn: { stream: [{ text: '' }] }, index };
    }
    state.used.add(at);
    await wait(clock, turn.delayMs ?? 0, options.abortSignal);
    if (turn.error) throw scriptedError(turn.error);
    return { turn, index };
  }

  return {
    specificationVersion: 'v4',
    provider,
    modelId: slug,
    supportedUrls: {},
    async doGenerate(options) {
      const { turn, index } = await take(options);
      if ((turn.stream ?? []).some((i) => 'abortAfterChunks' in i)) {
        state.aborts.push({ call: index, usage: turn.usageOnAbort });
        throw droppedStream();
      }
      return {
        content: contentOf(turn),
        finishReason: finishOf(turn),
        usage: usageOf(turn),
        warnings: [],
      };
    },
    async doStream(options) {
      const { turn, index } = await take(options);
      const steps = stepsOf(turn);
      let cut = false;
      const recordAbort = () => {
        if (cut) return;
        cut = true;
        state.aborts.push({ call: index, usage: turn.usageOnAbort });
      };
      options.abortSignal?.addEventListener('abort', recordAbort, { once: true });
      return {
        stream: new ReadableStream<StreamPart>({
          async pull(controller) {
            let step = steps.shift();
            while (step && 'wait' in step) {
              await wait(clock, step.wait, options.abortSignal);
              step = steps.shift();
            }
            if (!step) controller.close();
            else if ('fail' in step) {
              recordAbort();
              controller.error(step.fail);
            } else controller.enqueue(step.part);
          },
        }),
      };
    },
  };
}
