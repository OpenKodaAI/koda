import { createHash } from 'node:crypto';
import { ModelIdSchema } from '@koda/contracts/entities/model';
import { KodaError } from '../../kernel';
import type { Settle } from '../../guardrails';
import { embeddingText } from '../../provider-net';
import type { EmbeddingProvider } from '../../memory';
import type { ModelInfo } from '../../providers';
import type { MediaPolicyDeps } from './media-policy';

type Call = { modelId: string; projectedMicro: number | null };
interface Gateway {
  specialist(model: ModelInfo, kind: 'embedding'): boolean;
  permitted(call: Call): boolean;
  send<T>(
    call: Call,
    signal: AbortSignal,
    run: (signal: AbortSignal, settle: Settle) => Promise<T>,
    budgetCode?: 'knowledge.budget_paused',
  ): Promise<T>;
}

export function embeddingProvider(d: MediaPolicyDeps, gateway: Gateway): EmbeddingProvider {
  const firstUse = d.db.conn
    .prepare(
      `SELECT min(created_at) FROM embedding_spaces
    WHERE provider_id=? AND model IN (?,?)`,
    )
    .pluck();

  function lookup(providerId: string, model: string) {
    const id = ModelIdSchema.safeParse(model).success ? model : providerId + ':' + model;
    const m = d.directory.model(id);
    if (!m || m.connectionId !== providerId || !gateway.specialist(m, 'embedding')) return;
    const settings = m.profile.embedding;
    if (!settings) return;
    const { dimensions, recallFloor, vectorOnlyFloor, queryPrefix, documentPrefix } = settings;
    const at = firstUse.get(providerId, m.slug, m.id);
    const date = new Date(typeof at === 'number' ? at : d.clock.now()).toISOString().slice(0, 10);
    const vector = createHash('sha256')
      .update(JSON.stringify([dimensions, queryPrefix ?? '', documentPrefix ?? '']))
      .digest('hex');
    const revision = m.slug + '@' + date + '#' + vector;
    return {
      modelId: m.id,
      profile: { revision, dimensions, recallFloor, vectorOnlyFloor },
      measure: (mode: 'query' | 'passage', text: string) =>
        d.estimateTokens(embeddingText(settings, mode, text)),
    };
  }

  function call(modelId: string, tokens: number) {
    const projectedMicro = d.cost.maxNextCallCost(modelId, tokens, 0).micro;
    return { modelId, projectedMicro };
  }

  return {
    profile: (providerId, model) => lookup(providerId, model)?.profile,
    countPassage(providerId, model) {
      const route = lookup(providerId, model);
      if (!route) throw new KodaError('embedding.unavailable');
      return (text) => route.measure('passage', text);
    },
    estimateCost(providerId, model, tokens) {
      const route = lookup(providerId, model);
      return route ? call(route.modelId, tokens).projectedMicro : null;
    },
    async permit(providerId, model, tokens) {
      const route = lookup(providerId, model);
      if (!route) throw new KodaError('embedding.unavailable');
      return gateway.permitted(call(route.modelId, tokens));
    },
    async embed({ providerId, model, revision, texts, mode, signal }) {
      const route = lookup(providerId, model);
      if (!route || route.profile.revision !== revision)
        throw new KodaError('embedding.unavailable');
      const tokens = texts.reduce((sum, text) => sum + route.measure(mode, text), 0);
      const { modelId } = route;
      return gateway.send(
        call(modelId, tokens),
        signal,
        (s, settle) => d.net.media.embed({ modelId, mode, texts, signal: s, settle }),
        mode === 'passage' ? 'knowledge.budget_paused' : undefined,
      );
    },
  };
}
