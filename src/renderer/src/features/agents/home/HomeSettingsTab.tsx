import { Settings2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { PermissionMode } from '@/domain';
import type { AgentView } from '@/services';
import { Button, EffortSlider, Field, Select, Switch } from '@/design-system/primitives';
import { countText, knownMemoryCount } from '../lib/counts';
import { applyAgentEdit } from '../store/agent-writes';
import { permissionModes } from '../lib/permissions';
import { ModelPicker } from '../common/ModelPicker';
import { ExternalAccess } from '../sections/ExternalAccess';
import {
  resolveModelEffort,
  useModelEfforts,
  RuntimeGuarantee,
  usePermissionGate,
} from '@/features/providers';
import { useEffortLabels, useEffortNotes } from '@/shared/models';

export interface HomeSettingsTabProps {
  agent: AgentView;
}

/** Quick switches that apply immediately; the full editor holds everything else. */
export function HomeSettingsTab({ agent }: HomeSettingsTabProps) {
  const { t } = useTranslation('agents');
  const effortLabels = useEffortLabels();
  const effortNotes = useEffortNotes();
  const { levels, drawing } = useModelEfforts(agent.modelId);
  // Each switch saves at once (`agents.update`); a refusal is toasted by the data layer.
  const patch = (next: Partial<AgentView>) =>
    void applyAgentEdit(agent, { ...agent, ...next }).catch(() => undefined);

  const gate = usePermissionGate({ agentId: agent.coreId }, agent.permissions.mode, (mode) =>
    patch({ permissions: { ...agent.permissions, mode } }),
  );
  return (
    <div className="flex flex-col gap-4 px-1">
      <Field label={t('model.model')}>
        <ModelPicker
          value={{ providerId: agent.providerId, modelId: agent.modelId }}
          onChange={(choice) => {
            if (choice.modelId === agent.modelId) return;
            // L04 §5.6: the saved level follows the new model's ladder (toast when adjusted).
            void resolveModelEffort(choice.modelId, agent.effort).then((effort) =>
              patch({
                ...choice,
                effort,
                credentialId: null,
                fallbackAllowCrossing: false,
                ...(choice.modelId === agent.fallbackModelId ? { fallbackModelId: null } : {}),
              }),
            );
          }}
        />
      </Field>

      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium text-fg-secondary">{t('model.effort')}</span>
        {levels && levels.length === 0 ? (
          <p className="text-xs text-fg-muted">{t('providers:no_reasoning_control')}</p>
        ) : null}
        <EffortSlider
          levels={levels}
          model={drawing}
          value={agent.effort}
          onValueChange={(effort) => patch({ effort })}
          labels={effortLabels}
          notes={effortNotes}
          aria-label={t('model.effort')}
        />
      </div>

      <RuntimeGuarantee policy={gate.policy} />
      {gate.dialog}
      {gate.needsReview && (
        <Button variant="secondary" size="sm" onClick={() => gate.choose('full-access')}>
          {t('providers:policy.title')}
        </Button>
      )}
      <ExternalAccess compact policy={gate.policy} agent={agent} patch={patch} />
      <label className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-fg-secondary">{t('permissions.mode')}</span>
        <Select<PermissionMode>
          value={agent.permissions.mode}
          onValueChange={gate.choose}
          options={permissionModes.map((mode) => ({
            value: mode,
            disabled: !!gate.reason(mode),
            label: t(`permissions.modes.${mode}.label`),
            description: gate.reason(mode) ?? t(`permissions.modes.${mode}.short`),
          }))}
        />
      </label>

      <div className="flex items-center justify-between gap-3 rounded-lg bg-surface px-3 py-2.5">
        <div className="flex min-w-0 flex-col">
          <span className="text-sm">{t('memory.enabled')}</span>
          <span className="text-xs text-fg-muted">
            {countText(agent.counts?.memory ?? knownMemoryCount(agent.memory), (count) =>
              t('memory.count', { count }),
            )}
          </span>
        </div>
        <Switch
          checked={agent.memoryEnabled}
          onCheckedChange={(memoryEnabled) => patch({ memoryEnabled })}
          aria-label={t('memory.enabled')}
        />
      </div>

      <Button asChild variant="secondary" icon={<Settings2 strokeWidth={1.75} />}>
        <Link to={`/agents/${agent.id}`}>{t('home.openSettings')}</Link>
      </Button>
    </div>
  );
}
