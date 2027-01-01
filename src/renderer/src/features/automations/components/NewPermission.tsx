import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { brandLabel } from '@/design-system/brands';
import { Button, Field, Input, SegmentedControl, Select } from '@/design-system/primitives';
import { runCommand, type InputOf } from '@/services';
import { useIntegrationViews } from '@/services/integrations';
import { splitArgs } from '../lib/args';

export interface NewPermissionProps {
  automationId: string;
  onClose: () => void;
}

type Matcher = InputOf<'guardrails.createRule'>['rule']['matcher'];

/** Adds a command or a recipient that this automation may use on its own (L09 §5.14). */
export function NewPermission({ automationId, onClose }: NewPermissionProps) {
  const { t } = useTranslation('automations');
  const id = useId();
  const [kind, setKind] = useState<'command' | 'recipient'>('command');
  const [command, setCommand] = useState('');
  const [account, setAccount] = useState('');
  const [target, setTarget] = useState('');
  const [pending, setPending] = useState(false);
  const accounts = (useIntegrationViews().data ?? []).flatMap((service) =>
    service.accounts.map((row) => ({
      value: `${service.id}/${row.id}`,
      label: `${brandLabel(service.id)} · ${row.name || row.handle}`,
    })),
  );

  const matcher = (): Matcher | null => {
    if (kind === 'command') {
      const [program, ...args] = splitArgs(command);
      return program ? { kind, program, args, rest: 'none' } : null;
    }
    const [integrationId, accountId] = account.split('/');
    return integrationId && accountId && target.trim()
      ? { kind, integrationId, accountId, target: target.trim() }
      : null;
  };
  const next = matcher();

  const add = async () => {
    if (!next) return;
    setPending(true);
    try {
      await runCommand('guardrails.createRule', {
        rule: {
          automationId: automationId as `aut_${string}`,
          effect: 'allow',
          matcher: next,
          appliesUnattended: true,
        },
      });
      onClose();
    } catch {
      // The data layer said why; what was typed stays.
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-3">
      <SegmentedControl
        size="sm"
        aria-label={t('permissions.kind')}
        value={kind}
        onValueChange={setKind}
        className="self-start"
        options={[
          { value: 'command', label: t('permissions.command') },
          { value: 'recipient', label: t('permissions.recipient') },
        ]}
      />
      {kind === 'command' ? (
        <Field
          label={t('permissions.command')}
          hint={t('permissions.commandHint')}
          htmlFor={`${id}-command`}
        >
          <Input
            id={`${id}-command`}
            value={command}
            className="font-mono"
            spellCheck={false}
            placeholder="npm test"
            onChange={(event) => setCommand(event.target.value)}
          />
        </Field>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('form.account')} htmlFor={`${id}-account`}>
            <Select
              id={`${id}-account`}
              value={account}
              onValueChange={setAccount}
              placeholder={t('permissions.pickAccount')}
              options={accounts}
            />
          </Field>
          <Field
            label={t('permissions.target')}
            hint={t('permissions.targetHint')}
            htmlFor={`${id}-target`}
          >
            <Input
              id={`${id}-target`}
              value={target}
              onChange={(event) => setTarget(event.target.value)}
            />
          </Field>
        </div>
      )}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onClose}>
          {t('common:actions.cancel')}
        </Button>
        <Button
          size="sm"
          variant="primary"
          disabled={!next}
          loading={pending}
          onClick={() => void add()}
        >
          {t('permissions.allow')}
        </Button>
      </div>
    </div>
  );
}
