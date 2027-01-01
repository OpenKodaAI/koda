import { ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  Collapsible,
  Field,
  Meter,
  ModelSelect,
  Select,
  Slider,
  Switch,
} from '@/design-system/primitives';
import { resolveModelEffort, ModelCredential, useRuntimePolicy } from '@/features/providers';
import { useProviderViews } from '@/services';
import { useAgentContextUsage } from '@/shared/agents';
import { formatPercent, formatTokens } from '@/shared/lib/format';
import { cn } from '@/shared/lib/cn';
import { useDraft } from '../store/draft-context';
import { EffortControl } from '../common/EffortControl';
import { ModelPicker } from '../common/ModelPicker';
import { useModelSelectLabels } from '@/shared/models';
import { SectionFrame } from './SectionFrame';
import { ExternalAccess } from './ExternalAccess';
import { SettingRow } from './SettingRow';

export function ModelSection() {
  const { t, i18n } = useTranslation('agents');
  const draft = useDraft((state) => state.draft);
  const set = useDraft((state) => state.set);
  const update = useDraft((state) => state.update);
  const labels = useModelSelectLabels();
  const providers = useProviderViews();
  const connected = (providers.data ?? []).filter((provider) => provider.status === 'connected');
  const currentProvider = providers.data?.find((item) => item.id === draft.providerId);
  const model = currentProvider?.models.find((item) => item.id === draft.modelId);
  // The Core's live snapshot (`agents.live`); `null` while it has none: unknown, never a made-up 0.
  const share = useAgentContextUsage(draft);
  const original = useDraft((state) => state.original);
  const dirty = original.modelId !== draft.modelId || original.credentialId !== draft.credentialId;
  const policy = useRuntimePolicy({ agentId: draft.coreId });
  const compact = !dirty && !policy.reason && (!policy.caps || policy.caps.compact);
  const fallback = (providers.data ?? []).find((p) =>
    p.models.some((m) => m.id === draft.fallbackModelId),
  );

  // The fallback is any other model: the main one is left out of the list.
  const fallbackProviders = (providers.data ?? []).map((provider) => ({
    ...provider,
    models: provider.models.filter((item) => item.id !== draft.modelId),
  }));

  return (
    <SectionFrame section="model">
      <Field label={t('model.model')}>
        <ModelPicker
          value={{ providerId: draft.providerId, modelId: draft.modelId }}
          onChange={(choice) => {
            if (choice.modelId === draft.modelId) return;
            update((current) => ({
              ...current,
              ...choice,
              credentialId: null,
              fallbackAllowCrossing: false,
              ...(choice.modelId === current.fallbackModelId ? { fallbackModelId: null } : {}),
            }));
            // L04 §5.6: the saved level is rounded to the new model's ladder, with a toast.
            const name = connected
              .flatMap((provider) => provider.models)
              .find((item) => item.id === choice.modelId)?.name;
            void resolveModelEffort(choice.modelId, draft.effort, name).then((effort) => {
              if (effort !== draft.effort)
                update((current) =>
                  current.modelId === choice.modelId && current.effort === draft.effort
                    ? { ...current, effort }
                    : current,
                );
            });
          }}
        />
      </Field>
      {model && currentProvider && (
        <ModelCredential
          model={model}
          provider={currentProvider}
          value={draft.credentialId}
          onChange={(credentialId) =>
            update((current) => ({ ...current, credentialId, fallbackAllowCrossing: false }))
          }
        />
      )}

      <ExternalAccess
        compact
        agent={draft}
        policy={policy}
        dirty={dirty}
        patch={(next) => update((current) => ({ ...current, ...next }))}
      />
      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">{t('model.effort')}</h3>
        <EffortControl
          value={draft.effort}
          modelId={draft.modelId}
          onChange={(effort) => set('effort', effort)}
        />
      </div>

      <div className="divide-y divide-line rounded-lg border border-line bg-surface">
        <SettingRow
          title={t('model.fallback')}
          info={t('model.fallbackHint')}
          control={
            <ModelSelect
              variant="field"
              size="sm"
              className="w-48 xl:w-60"
              aria-label={t('model.fallback')}
              providers={fallbackProviders}
              value={draft.fallbackModelId}
              onValueChange={(fallbackModelId) =>
                update((current) => ({ ...current, fallbackModelId, fallbackAllowCrossing: false }))
              }
              labels={labels}
              inherit={{ label: t('model.noFallback') }}
              align="end"
            />
          }
        />
        {fallback && (
          <SettingRow
            title={t('model.crossing')}
            description={t('model.crossingHint', { provider: fallback.name })}
            control={
              <Switch
                checked={!!draft.fallbackAllowCrossing}
                aria-label={t('model.crossing')}
                disabled={!policy.local && !draft.fallbackAllowCrossing}
                onCheckedChange={(value) => set('fallbackAllowCrossing', value)}
              />
            }
          />
        )}
        <SettingRow
          title={t('model.autoCompact')}
          info={t('model.autoCompactHint')}
          description={
            compact
              ? undefined
              : dirty
                ? t('providers:policy.saveFirst')
                : (policy.reason ?? t('providers:policy.noCompact'))
          }
          control={
            <Switch
              disabled={!compact}
              checked={draft.autoCompact}
              onCheckedChange={(value) => set('autoCompact', value)}
              aria-label={t('model.autoCompact')}
            />
          }
        />
        {/* Unknown until the Core has a snapshot, and then there is nothing to draw. */}
        {share === null ? null : (
          <div className="flex flex-col gap-2 px-4 py-3">
            <div className="flex items-center justify-between gap-4 text-sm">
              <span>{t('model.contextUsage')}</span>
              <span className="text-xs text-fg-muted tabular">
                {model
                  ? t('model.contextOf', {
                      used: formatTokens(model.contextWindow * share, i18n.language),
                      total: formatTokens(model.contextWindow, i18n.language),
                    })
                  : formatPercent(share)}
              </span>
            </div>
            <Meter
              value={share}
              size="md"
              warnAt={0.75}
              criticalAt={0.9}
              aria-label={t('model.contextUsage')}
            />
          </div>
        )}
      </div>

      <Collapsible
        className="rounded-lg border border-line"
        trigger={(open) => (
          <button
            type="button"
            className="flex h-11 w-full items-center rounded-lg px-4 text-left text-sm outline-none hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring"
          >
            <span className="flex-1">{t('model.advanced')}</span>
            <ChevronDown
              aria-hidden
              strokeWidth={1.75}
              className={cn(
                'size-4 text-fg-muted transition-transform duration-(--duration-base)',
                open && 'rotate-180',
              )}
            />
          </button>
        )}
      >
        <div className="flex flex-col gap-5 border-t border-line px-4 py-4">
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between text-sm">
              <span>{t('model.temperature')}</span>
              <span className="font-mono text-xs text-fg-muted">
                {draft.temperature.toFixed(1)}
              </span>
            </div>
            <Slider
              min={0}
              max={1}
              step={0.1}
              value={draft.temperature}
              onValueChange={(value) => set('temperature', value)}
              aria-label={t('model.temperature')}
              marks={[
                { value: 0, label: t('model.precise') },
                { value: 1, label: t('model.creative') },
              ]}
            />
          </div>
          <SettingRow
            className="px-0"
            title={t('model.maxOutput')}
            info={t('model.maxOutputHint')}
            control={
              <Select
                className="w-32"
                value={String(draft.maxOutputTokens)}
                onValueChange={(value) => set('maxOutputTokens', Number(value))}
                options={[4_000, 8_000, 16_000, 32_000, 64_000].map((value) => ({
                  value: String(value),
                  label: formatTokens(value, i18n.language),
                }))}
              />
            }
          />
        </div>
      </Collapsible>
    </SectionFrame>
  );
}
