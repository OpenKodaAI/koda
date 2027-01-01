import { ModelSelect, Skeleton } from '@/design-system/primitives';
import { useProviderViews } from '@/services';
import { useModelSelectLabels } from '@/shared/models';

export interface ModelChoice {
  providerId: string;
  modelId: string;
}

export interface ModelPickerProps {
  value: ModelChoice;
  onChange: (next: ModelChoice) => void;
  id?: string;
  'aria-label'?: string;
}

/**
 * The agent's model as the shared rich `ModelSelect`: grouped by provider, full width. Inside a
 * `Field` it takes the field's label; elsewhere pass `aria-label`.
 */
export function ModelPicker({ value, onChange, id, 'aria-label': ariaLabel }: ModelPickerProps) {
  const labels = useModelSelectLabels();
  const providers = useProviderViews();

  if (providers.status !== 'ready') return <Skeleton className="h-control-md w-full rounded-md" />;

  return (
    <ModelSelect
      id={id}
      variant="field"
      size="md"
      className="w-full"
      aria-label={ariaLabel}
      providers={providers.data}
      value={value.modelId || null}
      labels={labels}
      onValueChange={(modelId) => {
        if (!modelId) return;
        const provider = providers.data.find((item) =>
          item.models.some((model) => model.id === modelId),
        );
        if (provider) onChange({ providerId: provider.id, modelId });
      }}
    />
  );
}
