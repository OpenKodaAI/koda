import { useMemo } from 'react';
import type { Model, ReasoningEffort } from '@/domain';
import type { EffortModel } from '@/design-system/effort';
import { toast } from '@/design-system/primitives';
import { providerCommands, useModelViews, useProviderViews } from '@/services';
import { i18n } from '@/shared/i18n';

/**
 * A model's effort levels (L04 §5.6 `Model.efforts`, ascending): the levels the effort control
 * shows, and what decides the drawing of its last one. `undefined` while the model is unknown (not
 * listed, or the list has not arrived): nothing is offered rather than guessed.
 */
export function useModelEfforts(modelId: string | null | undefined): {
  model: Model | undefined;
  levels: readonly ReasoningEffort[] | undefined;
  drawing: EffortModel | undefined;
} {
  const models = useModelViews();
  const providers = useProviderViews();
  return useMemo(() => {
    const model = modelId ? models.data?.find((item) => item.id === modelId) : undefined;
    if (!model) return { model, levels: undefined, drawing: undefined };
    const provider = providers.data?.find((item) => item.id === model.providerId)?.brand;
    return { model, levels: model.efforts, drawing: { slug: model.slug, provider } };
  }, [models.data, providers.data, modelId]);
}

const label = (level: ReasoningEffort) => i18n.t(`effort.${level}`, { ns: 'common' });

/**
 * The level to save after the model changed (L04 §5.6): `providers.resolveEffort` rounds the saved
 * level to the new model's ladder; when it was adjusted, the `effort.adjusted` toast says so and
 * the effective level is what gets saved. A model without reasoning control keeps the saved level
 * (it is ignored at send time). On a Core that cannot answer, the level is kept.
 */
export async function resolveModelEffort(
  modelId: string,
  effort: ReasoningEffort,
  modelName?: string,
): Promise<ReasoningEffort> {
  try {
    const { effective, adjusted } = await providerCommands.resolveEffort(modelId, effort);
    if (effective === null) return effort;
    if (adjusted) {
      toast({
        title: i18n.t('effort.adjusted', {
          ns: 'common',
          from: label(effort),
          to: label(effective),
          model: modelName ?? modelId,
        }),
      });
    }
    return effective;
  } catch {
    return effort;
  }
}
