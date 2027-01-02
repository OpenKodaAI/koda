import * as z from 'zod';
import { EffortLevelSchema } from '@koda/contracts/entities/common';
import { RuntimeUsageSchema } from '@koda/contracts/entities/runtime';
import type { ExternalKind } from '../ports';

export const record = z.record(z.string(), z.unknown());
const count = z.int().nonnegative();
const cost = z.number().nonnegative();

/** A level that is not on the ladder of L04 §5.6 is left out (ADR 0210). */
export function codexModels(raw: unknown) {
  const level = EffortLevelSchema.nullable().catch(null);
  const entry = z.object({
    model: z.string().min(1).max(256),
    supportedReasoningEfforts: z.array(z.object({ reasoningEffort: level })),
    defaultReasoningEffort: level,
  });
  return z
    .object({ data: z.array(entry).max(500) })
    .parse(raw)
    .data.map((m) => ({
      slug: m.model,
      efforts: m.supportedReasoningEfforts.flatMap((e) => e.reasoningEffort ?? []),
      defaultEffort: m.defaultReasoningEffort,
    }));
}

function counts(data: Record<string, unknown>, kind: ExternalKind) {
  const out: Record<string, number> = {};
  const fields = {
    inputTokens: data.inputTokens ?? data.input_tokens,
    outputTokens: data.outputTokens ?? data.output_tokens,
    cacheReadTokens:
      data.cacheReadTokens ??
      data.cacheReadInputTokens ??
      data.cache_read_input_tokens ??
      data.cachedInputTokens,
    cacheWrite5mTokens:
      data.cacheWriteTokens ?? data.cacheCreationInputTokens ?? data.cache_creation_input_tokens,
    reasoningTokens: data.reasoningTokens ?? data.reasoningOutputTokens,
  };
  for (const [key, value] of Object.entries(fields))
    if (value != null) out[key] = count.parse(value);
  if (kind === 'codex') {
    if (out.inputTokens !== undefined)
      out.inputTokens = count.parse(out.inputTokens - (out.cacheReadTokens ?? 0));
    if (out.outputTokens !== undefined)
      out.outputTokens = count.parse(out.outputTokens - (out.reasoningTokens ?? 0));
  }
  return out;
}

export function usage(kind: ExternalKind, raw: unknown, slug: string, seq: number) {
  const data = record.parse(raw);
  function report(modelSlug: string, value: unknown, threadRef?: unknown) {
    const entry = record.parse(value);
    const amount =
      entry.costUSD ?? (modelSlug === slug && !data.modelUsage ? data.total_cost_usd : undefined);
    const measured = counts(entry, kind);
    if (!Object.keys(measured).length && amount == null) return [];
    return [
      RuntimeUsageSchema.parse({
        type: 'usage.reported',
        modelSlug,
        estimated: false,
        usage: measured,
        ...(amount == null ? {} : { costMicro: Math.round(cost.parse(amount) * 1e6) }),
        ...(threadRef === undefined
          ? { reportKind: 'per-turn' }
          : { threadRef: z.string().min(1).parse(threadRef), reportKind: 'cumulative' }),
        reportSeq: seq++,
      }),
    ];
  }
  if (kind === 'claude-cli' && data.modelUsage) {
    const entries = Object.entries(record.parse(data.modelUsage));
    if (entries.length) return entries.flatMap(([model, entry]) => report(model, entry));
  }
  if (kind === 'codex') {
    const tokens = record.parse(data.tokenUsage);
    return tokens.last
      ? report(slug, tokens.last)
      : report(slug, tokens.total, z.string().min(1).parse(data.threadId));
  }
  return report(z.string().parse(data.model ?? slug), data.usage ?? data);
}
