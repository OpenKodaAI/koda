import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, Field, Input, RadioGroup } from '@/design-system/primitives';
import { useHostName } from '@/features/hosts';
import { runCommand } from '@/services';
import { localTarget, targetOf, type Installation } from './installations';
import { useRuntimeAction } from './use-runtime-action';

interface LoginFormProps {
  entry: Installation;
  onClose: () => void;
  onChanged: () => void;
}
export function LoginForm({ entry, onClose, onChanged }: LoginFormProps) {
  const { t } = useTranslation('providers');
  const [label, setLabel] = useState('');
  const [mode, setMode] = useState<'isolated' | 'system'>('isolated');
  const { pending, run, failure } = useRuntimeAction();
  const hasSystem = entry.credentials.some((c) => c.isolated === false);
  const nameOf = useHostName();
  // The list of accounts holds the ones of each computer.
  const systemName =
    mode === 'system' && entry.hostId !== localTarget
      ? `${t('runtime.system')} · ${nameOf(entry.hostId)}`.slice(0, 80)
      : '';
  const name = label.trim() || systemName;
  const save = () =>
    run(
      () =>
        runCommand('runtimes.addLogin', {
          runtime: entry.kind,
          ...targetOf(entry.hostId),
          isolated: mode === 'isolated',
          ...(name ? { label: name } : {}),
        }),
      () => {
        onClose();
        onChanged();
      },
    );
  return (
    <Dialog
      open
      title={t('runtime.addLogin')}
      closeLabel={t('common:actions.close')}
      onOpenChange={() => {
        if (!pending) onClose();
      }}
      footer={
        <>
          <Button variant="ghost" disabled={pending} onClick={onClose}>
            {t('common:actions.cancel')}
          </Button>
          <Button
            variant="primary"
            loading={pending}
            disabled={mode === 'system' && hasSystem}
            onClick={() => void save()}
          >
            {t('runtime.addLogin')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label={t('runtime.label')} optional optionalLabel={t('common:optional')}>
          <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} />
        </Field>
        <RadioGroup
          value={mode}
          onValueChange={setMode}
          aria-label={t('runtime.location')}
          options={[
            {
              value: 'isolated',
              label: t('runtime.isolated'),
              description: t('runtime.isolatedHint'),
            },
            {
              value: 'system',
              label: t('runtime.system'),
              description: t(hasSystem ? 'runtime.systemExists' : 'runtime.systemHint'),
              disabled: hasSystem,
            },
          ]}
        />
        {failure && (
          <p role="alert" className="text-sm text-danger">
            {failure}
          </p>
        )}
      </div>
    </Dialog>
  );
}
