import { useTranslation } from 'react-i18next';
import { EffortSlider, isMaximumEffort, ModelSelect } from '@/design-system/primitives';
import type { ReasoningEffort } from '@/domain';
import { useEffortLabels, useEffortNotes, useModelSelectLabels } from '@/shared/models';
import { cn } from '@/shared/lib/cn';
import { useChat } from '../chat-context';

export interface ModelPickerProps {
  modelId: string;
  disabled?: boolean;
  effort: ReasoningEffort;
  onModelChange: (modelId: string) => void;
  onEffortChange: (effort: ReasoningEffort) => void;
}

/**
 * The composer's model: the rich `ModelSelect` with the level in the button and the slider under the
 * list. At the last level of the model its drawing goes on in the button, also while it is closed.
 */
export function ModelPicker({
  modelId,
  disabled,
  effort,
  onModelChange,
  onEffortChange,
}: ModelPickerProps) {
  const { t } = useTranslation('chat');
  const { providers, conversation } = useChat();
  const labels = useModelSelectLabels();
  const efforts = useEffortLabels();
  const notes = useEffortNotes();
  const provider = providers.find(({ models }) => models.some(({ id }) => id === modelId));
  const model = provider?.models.find(({ id }) => id === modelId);
  // Unknown until the model is listed: nothing to choose then (L04 §5.6).
  const levels = model?.efforts;
  const noControl = levels !== undefined && levels.length === 0;
  const isMaximum = isMaximumEffort(effort, levels);

  return (
    <ModelSelect
      id={'chat-model-' + conversation.id}
      variant="ghost"
      size="md"
      side="top"
      align="end"
      providers={providers}
      disabled={disabled}
      value={modelId}
      onValueChange={(next) => {
        if (!next) return;
        onModelChange(next);
      }}
      labels={labels}
      aria-label={t('composer.model')}
      className="max-w-72 min-w-0 shrink [&>svg]:hidden @sm:[&>svg]:block"
      runtimeInTrigger={false}
      triggerAddon={
        noControl ? undefined : (
          <span
            data-effort={effort}
            className={cn(
              'hidden shrink-0 font-normal @md:inline',
              isMaximum ? 'effort-ink' : 'text-fg-muted',
            )}
          >
            {efforts[effort]}
          </span>
        )
      }
      atMaximumEffort={isMaximum}
      atUltraEffort={effort === 'ultra' && levels?.includes('ultra')}
      footer={
        levels === undefined ? undefined : (
          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-fg-secondary">{t('composer.effort')}</span>
            {noControl ? (
              <span className="text-xs text-fg-muted">{t('providers:no_reasoning_control')}</span>
            ) : null}
            <EffortSlider
              levels={levels}
              model={model && { slug: model.slug, provider: provider?.brand }}
              value={effort}
              onValueChange={onEffortChange}
              labels={efforts}
              notes={notes}
              aria-label={t('composer.effort')}
            />
          </div>
        )
      }
    />
  );
}
