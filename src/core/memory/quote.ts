import { setImmediate as yieldTurn } from 'node:timers/promises';
import { KodaError, slice } from '../kernel';
import { passagesRead } from './reads';
import type { EmbeddingDeps } from './runtime-ports';
import { candidate, kept, planBuild, type Choice, type Quote } from './spaces';

/** The Core counts for this long and then lets other work in. */
const COUNT_MS = 4;
/** The pages wait for the count, and a large library on a slow computer needs minutes. */
const LIMIT_MS = 30 * 60_000;

export function createChoices(d: EmbeddingDeps, signal: AbortSignal) {
  let last = 0;
  return {
    /** Another decision about the space was made, so a quote that is on its way is void. */
    changed: () => void last++,
    /** Quotes the choice, and gives the write that applies it. */
    async plan(choice: Choice, confirmation: Parameters<typeof planBuild>[2]) {
      const mine = ++last;
      let quote: Quote | undefined;
      while (!quote && candidate(d, choice).providerId && !kept(d, choice))
        quote = await quoteBuild(d, choice, signal);
      if (mine !== last) throw new KodaError('rpc.cancelled');
      return planBuild(d, choice, confirmation, quote);
    },
  };
}

/**
 * What a new space costs, or `undefined` when the choice needs no new one. A reader thread brings
 * the passages, and they are counted in short slices (R5497).
 */
async function quoteBuild(
  d: EmbeddingDeps,
  choice: Choice,
  signal: AbortSignal,
): Promise<Quote | undefined> {
  const { providerId, model } = candidate(d, choice);
  if (!providerId || kept(d, choice)) return undefined;
  const count = d.provider.countPassage(providerId, model);
  let tokens = 0;
  let over = slice(d.clock, COUNT_MS);
  for await (const page of pages(d, signal)) {
    for (const text of page) {
      tokens += count(text);
      if (!over()) continue;
      await yieldTurn();
      if (signal.aborted) throw new KodaError('rpc.cancelled');
      over = slice(d.clock, COUNT_MS);
    }
  }
  return { tokens, costMicro: d.provider.estimateCost(providerId, model, tokens) };
}

/** Without a pool, as in the tests of this module, the rows are read at once. */
function pages(d: EmbeddingDeps, signal: AbortSignal): AsyncIterable<string[]> | string[][] {
  return d.readers
    ? d.readers.stream(passagesRead, {}, { signal, timeoutMs: LIMIT_MS, background: true })
    : [...passagesRead.pages({ conn: d.db.conn, check: () => undefined }, {})];
}
