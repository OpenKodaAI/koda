import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Card,
  EffortSlider,
  InfoTip,
  ModelSelect,
  PageBody,
  Switch,
  sortEfforts,
} from '@/design-system/primitives';
import { setDefaultEffort, setFallback } from '../lib/actions';
import { useProvidersData } from '../lib/data';
import { allModels, pickFallback } from '../store';
import { defaultRoles } from '../lib/role-icons';
import { DefaultRoleRow } from './DefaultRoleRow';
import { useEffortLabels, useModelSelectLabels } from '@/shared/models';

/** Which model does what by default, the fallback, and default reasoning effort (L04 §5.8). */
export function DefaultsTab() {
  const { t } = useTranslation('providers');
  const { providers, defaults } = useProvidersData();
  const fallback = defaults.fallback;
  const effortLabels = useEffortLabels();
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
    <PageBody maxWidth="md" className="flex flex-col gap-10 px-8 pt-8 pb-12">
      <section aria-labelledby="defaults-roles" className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <h2 id="defaults-roles" className="text-lg font-medium">
            {t('defaults.title')}
          </h2>
          <InfoTip>{t('defaults.description')}</InfoTip>
        </div>
        <Card className="divide-y divide-line p-0">
          {defaultRoles.map((role) => (
            <DefaultRoleRow key={role} role={role} />
          ))}
        </Card>
      </section>

      <section aria-labelledby="defaults-behaviour" className="flex flex-col gap-3">
        <h2 id="defaults-behaviour" className="text-lg font-medium">
          {t('defaults.behaviour')}
        </h2>
        <Card className="divide-y divide-line p-0">
          <div className="flex min-h-13 flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-3">
            <div className="flex min-w-0 flex-1 flex-col">
              <label htmlFor="fallback-switch" className="text-sm font-medium">
                {t('defaults.fallback')}
              </label>
              <p className="text-sm text-fg-secondary">{t('defaults.fallbackHint')}</p>
            </div>
            <div className="flex items-center gap-3">
              <ModelSelect
                providers={providers}
                value={shownFallback}
                disabled={!fallback.enabled}
                onValueChange={(modelId) => {
                  if (modelId) void setFallback(fallback, { modelId, allowCrossing: false });
                }}
                labels={labels}
                align="end"
                aria-label={t('defaults.fallbackModel')}
                className="w-64"
              />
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
          <div className="flex min-h-13 flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-3">
            <div className="flex min-w-0 flex-1 flex-col">
              <label htmlFor="fallback-crossing" className="text-sm font-medium">
                {t('defaults.allowCrossing')}
              </label>
              <p className="text-sm text-fg-secondary">{t('defaults.allowCrossingHint')}</p>
            </div>
            <Switch
              id="fallback-crossing"
              checked={fallback.allowCrossing}
              disabled={!fallback.enabled}
              onCheckedChange={(allowCrossing) => void setFallback(fallback, { allowCrossing })}
            />
          </div>
          {levels.length > 0 ? (
            <div className="flex min-h-13 flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-3">
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="text-sm font-medium">{t('defaults.effort')}</span>
                <p className="text-sm text-fg-secondary">{t('defaults.effortHint')}</p>
              </div>
              <EffortSlider
                levels={levels}
                value={defaults.effort}
                onValueChange={(effort) => void setDefaultEffort(effort)}
                labels={effortLabels}
                aria-label={t('defaults.effort')}
                className="w-64"
              />
            </div>
          ) : null}
        </Card>
      </section>
    </PageBody>
  );
}
