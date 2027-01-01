import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Agent, Model, Provider } from '@/domain';
import { Button, Dialog } from '@/design-system/primitives';
import {
  RuntimeGuarantee,
  RuntimeList,
  useRuntimePolicy,
  type RuntimeTarget,
} from '@/features/providers';
import { coreEntityId, useProviderViews } from '@/services';
import { modelRuntime } from '@/shared/models';

function modelAvailable(provider: Provider | undefined, model: Model | undefined) {
  return provider?.enabled && provider.status === 'connected' && model?.enabled && model.available;
}

export function TaskRuntime({ agent }: { agent: Agent }) {
  const { t } = useTranslation('providers');
  const [open, setOpen] = useState(false);
  const { data } = useProviderViews();
  const policy = useRuntimePolicy({
    agentId: coreEntityId('agt', agent.id) as RuntimeTarget['agentId'],
  });
  const provider = data?.find((p) => p.id === agent.providerId);
  const model = provider?.models.find((m) => m.id === agent.modelId);
  const runtime = policy.view?.runtime ?? (model && modelRuntime(model));
  const available = modelAvailable(provider, model);
  const name = runtime && t('runtime.name.' + runtime, { defaultValue: runtime });
  return (
    <section className="flex flex-col gap-2 text-xs" aria-label={t('policy.assignment')}>
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-fg-secondary">
          {[agent.name, model?.name, name].filter(Boolean).join(' · ')}
        </span>
        <RuntimeGuarantee policy={policy} />
      </div>
      {data && !available && <p className="text-warning">{t('policy.modelMissing')}</p>}
      {runtime && runtime !== 'native' && provider && (
        <>
          <Button
            className="self-start"
            variant="secondary"
            size="sm"
            onClick={() => setOpen(true)}
          >
            {t('policy.manage', { name })}
          </Button>
          <Dialog
            open={open}
            onOpenChange={setOpen}
            title={t('policy.manage', { name })}
            closeLabel={t('common:actions.close')}
          >
            <RuntimeList provider={provider} />
          </Dialog>
        </>
      )}
    </section>
  );
}
