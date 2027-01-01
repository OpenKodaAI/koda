import { createHash } from 'node:crypto';
import * as z from 'zod';
import { ToolNameSchema, type ToolClass } from '@koda/contracts/entities/tool';
import { KodaError } from '../../kernel';
import { MAX_RESULT_TOKENS_RANGE, type AnyToolSpec } from './spec';

/**
 * What the registry derives from a spec (L08 §2.1, §5.1): the normalised name, the JSON Schema
 * 2020-12 of the input, `definition_hash` and the definition's token estimate.
 */

export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/**
 * L08 §5.1: lower-case, non-name characters to `_`, a leading non-letter prefixed; names over 64
 * characters keep the first 57 and append `_` + 6 hex of sha256 of the whole name.
 */
export function normaliseToolName(raw: string): string {
  let name = raw.toLowerCase().replace(/[^a-z0-9_]/g, '_');
  if (!/^[a-z]/.test(name)) name = `t_${name}`;
  if (name.length > 64) name = `${name.slice(0, 57)}_${sha256(raw).slice(0, 6)}`;
  return name;
}

/** `ceil(chars / 3.5)` (L08 §5.4 fallback; X's tokenizer refines context accounting). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.5);
}

export function inputJsonSchema(spec: AnyToolSpec): Record<string, unknown> {
  return z.toJSONSchema(spec.input, {
    target: 'draft-2020-12',
    io: 'input',
    unrepresentable: 'any',
  });
}

export function outputJsonSchema(spec: AnyToolSpec): Record<string, unknown> | null {
  return spec.output
    ? z.toJSONSchema(spec.output, { target: 'draft-2020-12', unrepresentable: 'any' })
    : null;
}

export interface DerivedDefinition {
  inputSchema: string;
  outputSchema: string | null;
  definitionHash: string;
  tokenEstimate: number;
  staticClasses: readonly ToolClass[];
  dynamicClasses: boolean;
}

/** Checks the registry-load bounds of a spec and derives its stored columns. */
export function deriveDefinition(spec: AnyToolSpec): DerivedDefinition {
  if (!ToolNameSchema.safeParse(spec.name).success || normaliseToolName(spec.name) !== spec.name) {
    throw new KodaError('core.internal', { detail: `tool name ${spec.name} is not normalised` });
  }
  if (spec.description.length > 1_024) {
    throw new KodaError('core.internal', { detail: `${spec.name}: description over 1,024` });
  }
  const { min, max } = MAX_RESULT_TOKENS_RANGE;
  if (spec.maxResultTokens < min || spec.maxResultTokens > max) {
    throw new KodaError('core.internal', { detail: `${spec.name}: maxResultTokens out of range` });
  }
  if (spec.timeout.defaultMs <= 0 || spec.timeout.maxMs < spec.timeout.defaultMs) {
    throw new KodaError('core.internal', { detail: `${spec.name}: bad timeout` });
  }
  const input = JSON.stringify(inputJsonSchema(spec));
  const outputSchema = outputJsonSchema(spec);
  const output = outputSchema ? JSON.stringify(outputSchema) : null;
  const dynamicClasses = typeof spec.classes === 'function';
  return {
    inputSchema: input,
    outputSchema: output,
    definitionHash: sha256(`${spec.name}\n${spec.description}\n${input}\n${output ?? ''}`),
    tokenEstimate: estimateTokens(`${spec.name}${spec.description}${input}`),
    staticClasses:
      typeof spec.classes === 'function' ? [...(spec.listedClasses ?? [])] : [...spec.classes],
    dynamicClasses,
  };
}
