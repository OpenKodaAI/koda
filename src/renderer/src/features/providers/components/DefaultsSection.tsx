import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  EffortSlider,
  Fold,
  InfoTip,
  ModelSelect,
  Switch,
  sortEfforts,
} from '@/design-system/primitives';
import { setDefaultEffort, setFallback } from '../lib/actions';
import { useProvidersData } from '../lib/data';
import { allModels, pickFallback } from '../store';
import { defaultRoles } from '../lib/role-icons';
import { DefaultRoleRow } from './DefaultRoleRow';
import { useEffortLabels, useEffortNotes, useModelSelectLabels } from '@/shared/models';

const row = 'flex min-h-13 flex-wrap items-center justify-between gap-x-6 gap-y-2';

/** Which model does what, then what few people change: the fallback and the effort (L04 §5.8). */
export function DefaultsSection() {
  const { t } = useTranslation('providers');
  const { providers, defaults } = useProvidersData();
  const fallback = defaults.fallback;
  const effortLabels = useEffortLabels();
  const effortNotes = useEffortNotes();
  const labels = useModelSelectLabels();
  // Unset: a suggestion only, saved when the user picks it (the Core owns the fallback).
  const shownFallback = fallback.modelId ?? pickFallback(providers, defaults);
  // The default applies to every model (each rounds it, §5.6): the levels any enabled model has.
  const levels = useMemo(
    () =>
      sortEfforts(
        allModels(providers)
          .filter((model) => model.enabled)
          .flatMap((model) => model.efforts),
      ).filter((level) => level !== 'none'),
    [providers],
  );

  return (
    <section aria-labelledby="defaults-roles" className="flex flex-col">
      <h2 id="defaults-roles" className="pb-2 text-sm text-fg-muted">
        {t('defaults.title')}
      </h2>
      {defaultRoles.map((role) => (
        <DefaultRoleRow key={role} role={role} />
      ))}
      <Fold level={3} title={t('defaults.behaviour')} className="gap-2">
        <div className={row}>
          <label htmlFor="fallback-switch" className="group/tip flex items-center gap-2 text-base">
            {t('defaults.fallback')}
            <InfoTip>{t('defaults.fallbackHint')}</InfoTip>
          </label>
          <div className="flex items-center gap-3">
            {fallback.enabled ? (
              <ModelSelect
                providers={providers}
                value={shownFallback}
                onValueChange={(modelId) => {
                  if (modelId) void setFallback(fallback, { modelId, allowCrossing: false });
                }}
                labels={labels}
                align="end"
                aria-label={t('defaults.fallbackModel')}
                variant="plain"
                runtimeInTrigger={false}
              />
            ) : null}
            <Switch
              id="fallback-switch"
              checked={fallback.enabled}
              onCheckedChange={(enabled) =>
                void setFallback(fallback, {
                  enabled,
                  modelId: shownFallback,
                  allowCrossing: false,
                })
              }
            />
          </div>
        </div>
        {fallback.enabled ? (
          <div className={row}>
            <div className="flex min-w-0 flex-1 flex-col">
              <label htmlFor="fallback-crossing" className="text-base">
                {t('defaults.allowCrossing')}
              </label>
              <p className="text-sm text-fg-muted">{t('defaults.allowCrossingHint')}</p>
            </div>
            <Switch
              id="fallback-crossing"
              checked={fallback.allowCrossing}
              onCheckedChange={(allowCrossing) => void setFallback(fallback, { allowCrossing })}
            />
          </div>
        ) : null}
        {levels.length > 0 ? (
          <div className={row}>
            <span className="group/tip flex items-center gap-2 text-base">
              {t('defaults.effort')}
              <InfoTip>{t('defaults.effortHint')}</InfoTip>
            </span>
            <EffortSlider
              levels={levels}
              value={defaults.effort}
              onValueChange={(effort) => void setDefaultEffort(effort)}
              labels={effortLabels}
              notes={effortNotes}
              aria-label={t('defaults.effort')}
              className="w-56"
            />
          </div>
        ) : null}
      </Fold>
    </section>
  );
}
