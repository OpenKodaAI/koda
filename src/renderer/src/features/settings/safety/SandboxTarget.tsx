import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useHostName } from '@/features/hosts';
import type { GuardrailsState } from './types';
import { Badge, ConfirmDialog, Switch } from '@/design-system/primitives';
import { useCommand } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { LINUX_SANDBOX } from '@/shared/lib/repository';
import { ExternalLink } from '../components/ExternalLink';

type Sandbox = GuardrailsState['sandbox'][number];
const TONE = {
  active: 'success',
  unavailable: 'warning',
  unsandboxed: 'warning',
  not_applicable: 'neutral',
} as const;

/** One computer: whether its commands are confined, and whether they may run when they are not. */
export function SandboxTarget({ sandbox }: { sandbox: Sandbox }) {
  const { t } = useTranslation('settings');
  const id = useId();
  const allow = useCommand('guardrails.setAllowUnsandboxed');
  const [asking, setAsking] = useState(false);
  const local = sandbox.target === 'local';
  const nameOf = useHostName();
  const name = local ? t('safety.sandbox.local') : nameOf(sandbox.target);
  const host = local ? {} : { hostId: sandbox.target as `hst_${string}` };

  const change = (value: boolean) => {
    if (value && !sandbox.acknowledged) setAsking(true);
    else void allow.run({ value, ...host });
  };

  return (
    <li className="flex flex-col gap-2" data-sandbox={sandbox.target}>
      <div className="flex items-center gap-2">
        <span className="min-w-0 truncate text-sm text-fg">{name}</span>
        <Badge size="sm" dot tone={TONE[sandbox.status]}>
          {t(`safety.sandbox.status.${sandbox.status}`)}
        </Badge>
      </div>
      <p className="text-xs text-fg-muted">
        {sandbox.reasonKey
          ? translateMessage({ key: sandbox.reasonKey })
          : t(`safety.sandbox.hint.${sandbox.status}`)}
      </p>
      {/userns/.test(sandbox.reasonKey ?? '') && (
        <span className="-ml-2 self-start">
          <ExternalLink href={LINUX_SANDBOX} label={t('safety.sandbox.howTo')} />
        </span>
      )}
      <div className="flex items-center gap-3">
        <label htmlFor={id} className="min-w-0 flex-1 text-sm text-fg-secondary">
          {t('safety.sandbox.allow')}
        </label>
        <Switch
          id={id}
          checked={sandbox.allowUnsandboxed}
          disabled={allow.state === 'pending'}
          onCheckedChange={change}
        />
      </div>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t('safety.sandbox.askTitle', { name })}
        description={translateMessage({ key: 'guardrails.unsandboxed.ack' })}
        confirmLabel={t('safety.sandbox.accept')}
        cancelLabel={t('common:actions.cancel')}
        onConfirm={async () => {
          await allow.run({ value: true, acknowledge: true, ...host });
        }}
      />
    </li>
  );
}
