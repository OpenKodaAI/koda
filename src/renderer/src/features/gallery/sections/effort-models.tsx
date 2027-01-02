import { useState } from 'react';
import {
  EffortPill,
  EffortSlider,
  Field,
  isMaximumEffort,
  ModelSelect,
  Skeleton,
} from '@/design-system/primitives';
import type { ReasoningEffort } from '@/domain';
import { useProviderViews } from '@/services';
import { useEffortLabels, useModelSelectLabels } from '@/shared/models';
import { Specimen } from '../components/Specimen';
import type { GallerySection } from '../section';

const levels: ReasoningEffort[] = ['low', 'medium', 'high', 'max', 'ultra'];

function EffortModels() {
  const [compact, setCompact] = useState<ReasoningEffort>('medium');
  const [modelId, setModelId] = useState<string | null>(null);
  const [override, setOverride] = useState<string | null>(null);
  const providers = useProviderViews();
  // The app's own labels, so the specimens read exactly like the screens.
  const effortLabels = useEffortLabels();
  const modelLabels = useModelSelectLabels();

  return (
    <div className="flex flex-col gap-6">
      <Specimen
        title="EffortPill"
        description="Uppercase; the higher the level, the stronger the pill, without a colour. Ultra has its helpers. For summaries (review, previews, headers)."
        column
      >
        {(['sm', 'md'] as const).map((size) => (
          <div key={size} className="flex items-center gap-3">
            <span className="w-8 text-2xs text-fg-muted">{size}</span>
            {levels.map((level) => (
              <EffortPill key={level} effort={level} label={effortLabels[level]} size={size} />
            ))}
          </div>
        ))}
        <p className="flex items-center gap-2 text-sm text-fg-secondary">
          Opus 5.5 <EffortPill effort="max" label={effortLabels.max} />
        </p>
      </Specimen>
      <Specimen
        title="ModelSelect"
        description="The one model selector: providers as groups with their logo, each model with tier, context and price. Only connected providers are offered."
        column
      >
        {providers.status === 'ready' ? (
          <div className="grid grid-cols-2 gap-8">
            <div className="flex flex-col gap-4">
              <Field label="Model · field">
                <ModelSelect
                  providers={providers.data}
                  value={modelId ?? providers.data[0]?.models[0]?.id ?? null}
                  onValueChange={setModelId}
                  labels={modelLabels}
                />
              </Field>
              <Field label="Model override · field with inherit" hint="null = the agent's model">
                <ModelSelect
                  providers={providers.data}
                  value={override}
                  onValueChange={setOverride}
                  labels={modelLabels}
                  inherit={{
                    label: "Agent's model",
                    description: 'Use whatever the agent runs on',
                  }}
                />
              </Field>
            </div>
            <div className="flex flex-col gap-2">
              <span className="text-xs font-medium text-fg-secondary">ghost · toolbar</span>
              <div className="flex items-center gap-1 rounded-lg bg-raised p-1">
                {(['sm', 'md'] as const).map((size) => (
                  <ModelSelect
                    key={size}
                    variant="ghost"
                    size={size}
                    side="top"
                    aria-label="Model"
                    providers={providers.data}
                    value={modelId ?? providers.data[0]?.models[0]?.id ?? null}
                    onValueChange={setModelId}
                    labels={modelLabels}
                    triggerAddon={<span className="font-normal">{effortLabels[compact]}</span>}
                    atMaximumEffort={isMaximumEffort(compact, levels)}
                    atUltraEffort={compact === 'ultra'}
                    footer={
                      <EffortSlider
                        levels={levels}
                        aria-label="Reasoning effort"
                        value={compact}
                        onValueChange={setCompact}
                        labels={effortLabels}
                      />
                    }
                  />
                ))}
              </div>
            </div>
          </div>
        ) : (
          <Skeleton className="h-control-md w-full" />
        )}
      </Specimen>
    </div>
  );
}

export const section: GallerySection = {
  id: 'effort-models',
  title: 'Effort & models',
  order: 25,
  Component: EffortModels,
};
