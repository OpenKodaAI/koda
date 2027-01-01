import { useTranslation } from 'react-i18next';
import type { ReasoningEffort } from '@/domain';
import { EffortSlider } from '@/design-system/primitives';
import { useModelEfforts } from '@/features/providers';
import { useEffortLabels } from '@/shared/models';

export interface EffortControlProps {
  value: ReasoningEffort;
  onChange: (effort: ReasoningEffort) => void;
  /** The model whose levels the slider shows (L04 §5.6); unknown offers none. */
  modelId?: string;
}

/** The effort slider with a quiet one-line explanation of the selected level. */
export function EffortControl({ value, onChange, modelId }: EffortControlProps) {
  const { t } = useTranslation('agents');
  const labels = useEffortLabels();
  const { levels, drawing } = useModelEfforts(modelId);
  if (levels && levels.length === 0) {
    return <p className="text-sm text-fg-muted">{t('providers:no_reasoning_control')}</p>;
  }
  return (
    <div className="flex flex-col gap-2.5">
      <span aria-hidden className="text-sm text-fg-muted">
        {t('model.effort')}
      </span>
      <EffortSlider
        levels={levels}
        model={drawing}
        value={value}
        onValueChange={onChange}
        labels={labels}
        aria-label={t('model.effort')}
      />
      <p className="text-sm text-fg-muted">{t(`model.efforts.${value}.description`)}</p>
    </div>
  );
}
