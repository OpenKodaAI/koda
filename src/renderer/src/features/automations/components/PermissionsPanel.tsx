import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, IconButton, InfoTip } from '@/design-system/primitives';
import {
  ON_THIS_COMPUTER,
  coreEntityId,
  runCommand,
  usePagedQuery,
  type AgentView,
  type GuardrailRule,
} from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { NewPermission } from './NewPermission';

export interface PermissionsPanelProps {
  automationId: string;
  agent: AgentView | undefined;
}

/**
 * What runs of this automation may do with nobody at the computer (L09 §5.14, L18 §9): its own
 * allow rules, and those of the agent that also hold unattended. Only this computer edits them.
 */
export function PermissionsPanel({ automationId, agent }: PermissionsPanelProps) {
  const { t } = useTranslation('automations');
  const [adding, setAdding] = useState(false);
  const own = usePagedQuery('guardrails.rules', { automationId });
  const agentId = agent && coreEntityId('agt', agent.id);
  // Without an agent this is the query above, which has no rule of an agent.
  const shared = usePagedQuery('guardrails.rules', agentId ? { agentId } : { automationId });
  const allows = ({ effect, appliesUnattended, enabled, status }: GuardrailRule) =>
    effect === 'allow' && appliesUnattended && enabled && status === 'active';
  const mine = own.items.filter((rule) => rule.automationId === automationId);
  const inherited = shared.items.filter((rule) => rule.automationId === null && allows(rule));

  const remove = (ruleId: GuardrailRule['id']) =>
    runCommand('guardrails.deleteRule', { ruleId }).catch(() => undefined);

  return (
    <section aria-labelledby="automation-permissions" className="flex flex-col gap-2">
      <div className="flex min-h-7 items-center gap-1.5">
        <h2 id="automation-permissions" className="text-sm font-medium">
          {t('permissions.title')}
        </h2>
        {ON_THIS_COMPUTER ? <InfoTip>{t('permissions.hint')}</InfoTip> : null}
        <span className="flex-1" />
        {ON_THIS_COMPUTER && !adding ? (
          <Button
            size="sm"
            variant="ghost"
            icon={<Plus strokeWidth={1.75} />}
            onClick={() => setAdding(true)}
          >
            {t('permissions.add')}
          </Button>
        ) : null}
      </div>
      {ON_THIS_COMPUTER ? null : <p className="text-xs text-fg-muted">{t('localOnly')}</p>}
      {own.error ? (
        <p role="alert" className="text-xs text-danger">
          {translateMessage(own.error.messageRef)}
        </p>
      ) : own.status === 'ready' && mine.length === 0 && inherited.length === 0 ? (
        <p className="text-sm text-fg-muted">{t('permissions.none')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line rounded-lg border border-line bg-surface">
          {mine.map((rule) => (
            <li key={rule.id} className="flex items-center gap-2 px-3 py-1.5 text-sm">
              <span className="min-w-0 flex-1 truncate">{translateMessage(rule.preview)}</span>
              {ON_THIS_COMPUTER ? (
                <IconButton
                  size="sm"
                  label={t('permissions.remove', { rule: translateMessage(rule.preview) })}
                  onClick={() => void remove(rule.id)}
                >
                  <Trash2 strokeWidth={1.75} />
                </IconButton>
              ) : null}
            </li>
          ))}
          {inherited.map((rule) => (
            <li key={rule.id} className="flex items-center gap-2 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 truncate">{translateMessage(rule.preview)}</span>
              <span className="text-xs text-fg-muted">{t('permissions.fromAgent')}</span>
            </li>
          ))}
        </ul>
      )}
      {ON_THIS_COMPUTER && adding ? (
        <NewPermission automationId={automationId} onClose={() => setAdding(false)} />
      ) : null}
    </section>
  );
}
