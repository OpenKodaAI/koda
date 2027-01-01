import type { Enforcement } from '@/features/providers';
import type { AgentView } from '@/services';

export type ExternalAck = NonNullable<AgentView['externalRuntimeAcks']>[number];

export function externalAck(view: Enforcement): ExternalAck | undefined {
  const rows: ExternalAck['rows'] = [];
  for (const { guardrail: key, level: letter } of view.external.unenforced) {
    if (
      (key === 'scope' || key === 'approval' || key === 'denylist') &&
      (letter === 'N' || letter === 'A')
    )
      rows.push({ key, letter });
  }
  if (!rows.length) return;
  if (view.target === 'local') return { runtime: view.runtime, targetKey: 'local', rows };
  if (view.target.startsWith('hst_'))
    return { runtime: view.runtime, targetKey: view.target as ExternalAck['targetKey'], rows };
}

function sameTarget(a: ExternalAck, b: ExternalAck) {
  return a.targetKey === b.targetKey && a.runtime === b.runtime;
}

export function alreadyCovered(saved: readonly ExternalAck[], review: ExternalAck) {
  return saved.some(
    (item) =>
      sameTarget(item, review) &&
      review.rows.every((row) =>
        item.rows.some(
          (known) => known.key === row.key && (known.letter === 'N' || known.letter === row.letter),
        ),
      ),
  );
}

export function updateApprovals(saved: ExternalAck[], next: ExternalAck | undefined) {
  return next ? [...saved.filter((old) => !sameTarget(old, next)), next] : saved;
}

export function audienceReview(agent: AgentView, view: Enforcement | undefined) {
  const entry = view && externalAck(view);
  const saved = agent.externalRuntimeAcks ?? [];
  const missing = !!entry && !alreadyCovered(saved, entry);
  const signature = JSON.stringify([
    agent.coreId,
    agent.modelId,
    agent.credentialId,
    view?.runtime,
    view?.target,
    entry?.rows,
  ]);

  return { entry, saved, missing, signature };
}
