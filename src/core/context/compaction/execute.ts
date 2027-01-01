import { idSchema } from '@koda/contracts/schemas/ids';
import { KodaError } from '../../kernel';
import type { CompactionDeps } from './deps';
import { runtimeConfirmed } from './confirmation';
import { check, apply, type Job, type Result } from './persist';
import { type turns, splitTail, fit } from './layout';
import { visible, summaryPreamble } from './project';
import { restore } from './restore';
import { historyPlan, type Request } from './plan';
import { summarise } from './summary';
import type { HistoryEntry } from '../ports';
import { o200kCount } from '../tokens/tokenizer';

export async function execute(d: CompactionDeps, j: Job, r: Request) {
  check(d, j);
  const s = j.session;
  if (s.runtime !== 'native') {
    if (!d.runtime?.supports(s.runtime, s.id))
      throw new KodaError('context.unsupported_by_runtime');
    const result = await d.runtime.compact(s.id, j.stop.signal, j.focus);
    check(d, j);
    return runtimeConfirmed(d, j, typeof result === 'number' ? { afterTokens: result } : result);
  }
  const plan = r.entries
    ? historyPlan(d, j, r, { entries: visible(r.entries), measure: r.measure })
    : await preparePlan(d, j, r);
  const { next, threshold, target, prunes, list, after, prune } = plan;
  if (prunes.length && after <= target && j.trigger === 'auto') return prune();
  const { range, tail } = splitTail(list, threshold);
  if (!range.length) {
    if (prunes.length && !next) return prune();
    throw new KodaError(next ? 'handoff.failed' : 'context.nothing_to_compact');
  }
  return summariseToFit(d, j, plan, tail);
}

async function preparePlan(d: CompactionDeps, j: Job, r: Request) {
  const s = j.session;
  const { entries, measure } =
    (await d.prepare?.(s.id, r.nextId ?? s.model_id, j.stop.signal)) ?? r;
  const all = visible(entries ?? (await d.messages.history(s.id)));
  check(d, j);
  return historyPlan(d, j, r, { entries: all, measure });
}

type Plan = ReturnType<typeof historyPlan>;
type Turns = ReturnType<typeof turns>;

async function summariseToFit(d: CompactionDeps, j: Job, plan: Plan, initial: Turns) {
  const { base, list, prunes, tainted } = plan;
  let call = 0;
  let tail = initial;
  // At most two refits. A second shortening fixes the suffix to one whole turn.
  for (let refit = 0; refit <= 2; refit++) {
    check(d, j);
    const range = list.slice(0, list.length - tail.length);
    const covered = range.flatMap((t) => t.entries);
    const result: Result = {
      strategy: 'summary',
      prunes,
      tainted,
      after: 0,
      through: covered.at(-1)!.messageId,
      from: base.info?.from ?? covered[0]!.messageId,
      ...(base.info ? { start: base.info.start } : {}),
    };
    await compactRange(d, j, plan, result, range.map((t) => t.text).join('\n\n'), () => ++call);
    const candidate = fitSummary(d, j, plan, result, covered, tail);
    if (result.strategy === 'truncate' || candidate.layout.tail.length === tail.length)
      return finish(d, j, plan, result, candidate);
    tail = refit === 0 ? candidate.layout.tail : tail.slice(-1);
  }
  throw new KodaError('context.compaction_failed');
}

function fitSummary(
  d: CompactionDeps,
  j: Job,
  plan: Plan,
  result: Result,
  covered: HistoryEntry[],
  tail: Turns,
) {
  const s = j.session;
  const { threshold, target, native, tainted, all, measure, prefix, limit } = plan;
  const failed = result.strategy === 'truncate';
  const items = native ? [] : restore(d, s, all, covered, failed);
  const preambleFor = (texts: string[], through = result.through!) =>
    summaryPreamble(s.id, j.id, tainted, result.summary ?? '', {
      from: result.from!,
      through,
      items: texts,
    });
  const layout = fit({
    prefix,
    ...(measure
      ? {
          suffixTokens: (offset: number, kept: typeof items) => {
            if (!offset) return plan.after;
            const through = plan.list[offset - 1]!.entries.at(-1)!.messageId;
            return measure.estimate(
              plan.list.slice(offset).flatMap((t) => t.entries),
              preambleFor(
                kept.map((i) => i.text),
                through,
              ),
            ).estimateTokens;
          },
          overhead: (kept: typeof items) =>
            measure.estimate([], preambleFor(kept.map((i) => i.text))).estimateTokens,
        }
      : {}),
    limit,
    threshold: failed || j.trigger === 'overflow' ? target : threshold,
    summary: o200kCount(result.summary ?? ''),
    tail: failed ? plan.list : tail,
    truncate: failed,
    items,
  });
  return { layout, preambleFor };
}
function finish(
  d: CompactionDeps,
  j: Job,
  plan: Plan,
  result: Result,
  { layout, preambleFor }: ReturnType<typeof fitSummary>,
) {
  const { prune, measure, limit } = plan;
  result.tail = layout.tail[0]!.entries[0]!.messageId;
  const dropped = plan.list.length - layout.tail.length;
  if (!dropped) {
    // A failed optional summary cannot justify advancing an already fitting boundary.
    if (result.prunes.length) return prune();
    throw new KodaError('context.compaction_failed');
  }
  result.through = plan.list[dropped - 1]!.entries.at(-1)!.messageId;
  result.items = layout.items.map((i) => i.text);
  const preamble = preambleFor(result.items);
  const final = measure?.estimate(
    layout.tail.flatMap((t) => t.entries),
    preamble,
  );
  if (final) result.categories = final.categories;
  result.after = final?.estimateTokens ?? layout.total;
  if (result.after > limit) throw new KodaError('context.window_exceeded');
  return apply(d, j, result);
}

async function compactRange(
  d: CompactionDeps,
  j: Job,
  plan: Plan,
  result: Result,
  text: string,
  nextCall: () => number,
) {
  const s = j.session;
  const { native, model, next, threshold, base } = plan;
  if (native && d.native) {
    result.strategy = 'native';
    result.native = await d.native.compact({
      modelId: model.id,
      threshold,
      transcript: d.redactor.redact(text).text,
      signal: j.stop.signal,
    });
  } else {
    try {
      const answer = await summarise({
        nextKey(modelId) {
          const slug = modelId.slice(modelId.indexOf(':') + 1);
          const key = j.id + ':0:' + nextCall() + ':' + slug + ':0';
          result.usageKey = key;
          return key;
        },
        clock: d.clock,
        net: d.net,
        model,
        ...(next ? { next } : {}),
        ...(j.focus ? { focus: j.focus } : {}),
        signal: j.stop.signal,
        attribution: {
          sessionId: s.id,
          conversationId: s.conversation_id,
          agentId: idSchema('agt').parse(s.agent_id),
          ...(j.runId ? { runId: j.runId } : {}),
        },
        previous: base.previous,
        range: text,
        redact: (value) => d.redactor.redact(value).text,
      });
      result.summary = answer.text;
      result.modelId = answer.modelId;
    } catch (error) {
      if (!(error instanceof KodaError) || error.code !== 'context.compaction_failed') throw error;
      result.strategy = 'truncate';
    }
  }
}
