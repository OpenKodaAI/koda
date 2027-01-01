import { useTranslation } from 'react-i18next';
import type { GuardrailRule } from './types';
import { Badge, Button, toast } from '@/design-system/primitives';
import { useCommand } from '@/services';
import { ruleFacts, rulePreview } from './rule-text';

export interface PendingRuleProps {
  rule: GuardrailRule;
  agentName: string | undefined;
}

/** A rule made on another device: it allows nothing until someone confirms it here (L09 §5.7). */
export function PendingRule({ rule, agentName }: PendingRuleProps) {
  const { t } = useTranslation('settings');
  const confirm = useCommand('guardrails.confirmRule');
  const name = rulePreview(t, rule);
  const answer = async (accept: boolean) => {
    if (await confirm.run({ ruleId: rule.id, accept }))
      toast({
        title: t(accept ? 'safety.rules.confirmed' : 'safety.rules.discarded'),
        ...(accept ? { tone: 'success' as const } : {}),
      });
  };
  const pending = confirm.state === 'pending';
  return (
    <div className="flex flex-wrap items-start gap-3 py-3" data-rule={rule.id}>
      <div className="flex min-w-48 flex-1 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="min-w-0 text-sm break-words text-fg">{name}</span>
          <Badge size="sm" tone="warning" dot>
            {t('safety.rules.waiting')}
          </Badge>
        </div>
        <p className="text-xs text-fg-muted">{ruleFacts(t, rule, agentName).join(' · ')}</p>
        <p className="text-xs text-fg-secondary">{t('safety.rules.waitingHint')}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="ghost"
          disabled={pending}
          aria-label={t('safety.rules.discardNamed', { name })}
          onClick={() => void answer(false)}
        >
          {t('safety.rules.discard')}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          loading={pending}
          aria-label={t('safety.rules.confirmNamed', { name })}
          onClick={() => void answer(true)}
        >
          {t('safety.rules.confirm')}
        </Button>
      </div>
    </div>
  );
}
