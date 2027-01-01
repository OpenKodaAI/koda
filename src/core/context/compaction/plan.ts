import type { CompactionDeps } from './deps';
import { apply, type Job, type Result } from './persist';
import { prunable, replacePruned, turns } from './layout';
import { projection } from './project';
import { windowOf } from './session';
import type { CompactionInput } from '../ports';
import { o200kCount } from '../tokens/tokenizer';

export interface Request extends Partial<CompactionInput> {
  prefix?: number;
  nextId?: string;
  target?: number;
}

export function historyPlan(
  d: CompactionDeps,
  j: Job,
  r: Request,
  { entries: all, measure }: CompactionInput,
) {
  const s = j.session;
  const model = windowOf(d, s),
    next = r.nextId ? windowOf(d, s, r.nextId) : undefined;
  const { limit, threshold } = next ?? model;
  const target = r.target ?? Math.max(0, threshold - Math.floor(limit * 0.1));
  const native = model.native && !next && j.trigger !== 'overflow';
  const base = projection(d, s.id, all, model.id, !native);
  const prunes = native ? [] : prunable(base.entries);
  const { prefix, list, after, pruned } = estimatePlan(j, r, base, prunes, measure);
  const tainted = base.tainted || d.taint.state(s.id) === 'tainted';
  const prune = () =>
    apply(d, j, {
      strategy: 'prune',
      after,
      prunes,
      tainted,
      ...(pruned ? { categories: pruned.categories } : {}),
    });

  return {
    model,
    next,
    threshold,
    target,
    native,
    base,
    prunes,
    list,
    after,
    prune,
    tainted,
    all,
    measure,
    prefix,
    limit,
  };
}

function estimatePlan(
  j: Job,
  r: Request,
  base: ReturnType<typeof projection>,
  prunes: Result['prunes'],
  measure: CompactionInput['measure'],
) {
  const prefix = measure?.estimate([], null).estimateTokens ?? r.prefix ?? 0;
  const list = turns(replacePruned(base.entries, prunes), measure);
  const pruned = measure?.estimate(
    list.flatMap((t) => t.entries),
    base.preamble,
  );
  const after =
    pruned?.estimateTokens ??
    prefix + list.reduce((n, t) => n + t.tokens, 0) + o200kCount(base.preamble ?? '');
  j.before = Math.max(
    j.before,
    measure?.estimate(base.entries, base.preamble).estimateTokens ??
      after + prunes.reduce((n, p) => n + p.tokens, 0),
  );
  return { prefix, list, after, pruned };
}
