import { MockLanguageModelV4 } from 'ai/test';
import { FakeModelError, networkError, vendorError } from './errors';
import {
  FakeScriptSchema,
  type FakeScript,
  type FakeScriptInput,
  type FakeTurn,
  type FakeUsage,
} from './schema';

/** The part of `kernel/clock` the fake needs (a `FakeClock` in tests). */
export interface FakeTimer {
  setTimer(ms: number, fn: () => void): () => void;
}

/**
 * `FakeLanguageModel` (L28 §5.2): the AI SDK 7 language model of the `fake` brand, built on
 * `MockLanguageModelV4` so it satisfies the pinned `ai` interface. It replays a script, records
 * every call in full (`calls`: prompt, tools, provider options), and never touches the network.
 * Timing (`delayMs`, `tokensPerSecond`) runs on an injected clock only, never on real timers;
 * scripted errors are thrown in the vendor shapes of `./errors`.
 */

type CallOptions = MockLanguageModelV4['doGenerateCalls'][number];
type GenerateResult = Awaited<ReturnType<MockLanguageModelV4['doGenerate']>>;
type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;
type Content = GenerateResult['content'][number];

function lastUserText(options: CallOptions): string {
  const users = options.prompt.filter((m) => m.role === 'user');
  const last = users.at(-1);
  if (!last) return '';
  return last.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
}

function systemText(options: CallOptions): string {
  return options.prompt
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n');
}

function matches(turn: FakeTurn, options: CallOptions): boolean {
  const when = turn.when;
  if (!when) return true;
  if (when.lastUserIncludes !== undefined && !lastUserText(options).includes(when.lastUserIncludes))
    return false;
  if (when.system && !when.system.test(systemText(options))) return false;
  if (when.systemIncludes !== undefined && !systemText(options).includes(when.systemIncludes))
    return false;
  return true;
}

function contentOf(turn: FakeTurn): Content[] {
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

function usageOf(turn: FakeTurn): GenerateResult['usage'] {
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

function finishOf(turn: FakeTurn): GenerateResult['finishReason'] {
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

/** The stream as steps: parts, clock waits (`tokensPerSecond`) and a drop (`abortAfterChunks`). */
function stepsOf(turn: FakeTurn): Step[] {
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
    if (dropped()) return [...steps, { fail: networkError() }];
  }
  steps.push({ part: { type: 'finish', usage: usageOf(turn), finishReason: finishOf(turn) } });
  return steps;
}

export interface FakeModelOptions {
  /** Drives `delayMs` and `tokensPerSecond`; required when the script uses either. */
  clock?: FakeTimer | undefined;
}

export class FakeLanguageModel extends MockLanguageModelV4 {
  readonly script: FakeScript;
  /** Every call, in order, with its full options (prompt, tools, provider options). */
  readonly calls: CallOptions[] = [];
  /** Calls that were cut (scripted drop or abort signal), with the turn's `usageOnAbort`. */
  readonly aborts: { call: number; usage: FakeUsage | undefined }[] = [];
  private readonly used = new Set<number>();

  constructor(
    script: FakeScriptInput,
    modelId = 'fake-model',
    private readonly options: FakeModelOptions = {},
  ) {
    super({ provider: 'fake', modelId });
    this.script = FakeScriptSchema.parse(script);
    this.doGenerate = async (call) => {
      const turn = await this.take(call);
      if ((turn.stream ?? []).some((i) => 'abortAfterChunks' in i)) {
        this.aborts.push({ call: this.calls.length - 1, usage: turn.usageOnAbort });
        throw networkError();
      }
      return {
        content: contentOf(turn),
        finishReason: finishOf(turn),
        usage: usageOf(turn),
        warnings: [],
      };
    };
    this.doStream = async (call) => {
      const turn = await this.take(call);
      const steps = stepsOf(turn);
      const sleep = (ms: number) => this.sleep(ms, call.abortSignal);
      const index = this.calls.length - 1;
      let cut = false;
      const recordAbort = () => {
        if (cut) return;
        cut = true;
        this.aborts.push({ call: index, usage: turn.usageOnAbort });
      };
      call.abortSignal?.addEventListener('abort', recordAbort);
      return {
        stream: new ReadableStream<StreamPart>({
          async pull(controller) {
            let step = steps.shift();
            while (step && 'wait' in step) {
              await sleep(step.wait);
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
    };
  }

  private sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    const clock = this.options.clock;
    if (!clock) throw new FakeModelError('no-clock', 'delays need a clock (no real timers)');
    return new Promise((resolve, reject) => {
      const cancel = clock.setTimer(ms, resolve);
      signal?.addEventListener('abort', () => {
        cancel();
        reject(new DOMException('aborted', 'AbortError'));
      });
    });
  }

  private async take(options: CallOptions): Promise<FakeTurn> {
    this.calls.push(options);
    const index = this.script.turns.findIndex((t, i) => !this.used.has(i) && matches(t, options));
    const turn = index === -1 ? undefined : this.script.turns[index];
    if (!turn) {
      if (this.script.strict) throw new FakeModelError('unexpected', 'no scripted turn left');
      return { stream: [{ text: '' }] };
    }
    this.used.add(index);
    await this.sleep(turn.delayMs ?? 0, options.abortSignal);
    if (turn.error) throw vendorError(turn.error);
    return turn;
  }
}
