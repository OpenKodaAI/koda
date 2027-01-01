import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Provider, ProviderCredential } from '@/domain';
import { Button, Dialog, Field, Input, Select } from '@/design-system/primitives';
import { providerCommands } from '@/services';
import plans from '../../../../../../resources/plans.json';
import { useRuntimeAction } from './use-runtime-action';

interface PlanProps {
  brand: Provider['brand'];
  credential: ProviderCredential;
}
export function CredentialPlan({ brand, credential }: PlanProps) {
  const { t } = useTranslation('providers');
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState<string>();
  const [name, setName] = useState('');
  const [monthly, setMonthly] = useState('');
  const { pending, failure, run } = useRuntimeAction();
  const suggestions = plans.filter((p) => p.brand === brand);
  const edit = () => {
    setKey(undefined);
    setName(credential.plan?.name ?? '');
    setMonthly(credential.plan?.monthlyUsd?.toString() ?? '');
    setOpen(true);
  };
  const select = (value: string) => {
    const plan = suggestions.find((p) => p.key === value);
    if (!plan) return;
    setKey(value);
    setName(plan.name);
    setMonthly((plan.listMonthlyMicro / 1_000_000).toString());
  };
  const monthlyUsd = monthly === '' ? null : Number(monthly);
  const invalid =
    monthlyUsd !== null && (!Number.isFinite(monthlyUsd) || monthlyUsd < 0 || monthlyUsd > 10000);
  const save = () =>
    run(
      () =>
        providerCommands.updateCredential(credential.id, {
          plan: { name: name.trim(), monthlyUsd, ...(key ? { key } : {}) },
        }),
      () => setOpen(false),
    );
  return (
    <>
      <Button size="sm" variant="ghost" onClick={edit}>
        {t('runtime.editPlan', { name: credential.label })}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!pending) setOpen(next);
        }}
        title={t('runtime.editPlan', { name: credential.label })}
        description={t('runtime.planHint')}
        closeLabel={t('common:actions.close')}
        footer={
          <>
            <Button variant="ghost" disabled={pending} onClick={() => setOpen(false)}>
              {t('common:actions.cancel')}
            </Button>
            <Button
              variant="primary"
              loading={pending}
              disabled={!name.trim() || invalid}
              onClick={() => void save()}
            >
              {t('common:actions.save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          {suggestions.length > 0 && (
            <Field label={t('runtime.suggestions')}>
              <Select
                value={key ?? ''}
                placeholder={t('runtime.choosePlan')}
                onValueChange={select}
                options={suggestions.map((p) => ({ value: p.key, label: p.name }))}
              />
            </Field>
          )}
          <Field label={t('runtime.planName')}>
            <Input
              value={name}
              maxLength={80}
              onChange={(event) => {
                setName(event.target.value);
                setKey(undefined);
              }}
            />
          </Field>
          <Field
            label={t('runtime.monthly')}
            hint={t('runtime.unknownPrice')}
            error={invalid ? t('runtime.priceRange') : undefined}
          >
            <Input
              type="number"
              min="0"
              max="10000"
              step="any"
              value={monthly}
              onChange={(event) => setMonthly(event.target.value)}
            />
          </Field>
          {failure && (
            <p role="alert" className="text-sm text-danger">
              {failure}
            </p>
          )}
        </div>
      </Dialog>
    </>
  );
}
