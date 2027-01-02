import * as z from 'zod';
import { EFFORT_LEVELS, EffortLevelSchema } from '@koda/contracts/entities/common';
import type { RuntimeModel } from './ports';

/** The name of a model at a program, as Koda passes it back to the program. */
export const slug = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:+/-]{0,199}$/);

/**
 * A model that a program lists, with the levels it states (L05 §5.6). A level that is not on the
 * ladder of L04 §5.6 is left out. Codex lists `persistent` among its levels: a way of working that
 * goes on for hours without a message, not an amount of thought (ADR 0210).
 */
export function model(
  name: string,
  levels: unknown[] = [],
  preferred?: unknown,
  names = slug,
): RuntimeModel {
  const efforts = EFFORT_LEVELS.filter((level) => levels.includes(level));
  const stated = EffortLevelSchema.safeParse(preferred);
  const isOffered = stated.success && efforts.includes(stated.data);
  return { slug: names.parse(name), efforts, defaultEffort: isOffered ? stated.data : null };
}
