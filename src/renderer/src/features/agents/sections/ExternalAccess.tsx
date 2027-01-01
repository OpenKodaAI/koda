import { Link2, Lock, Users, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AgentPermissions } from '@/domain';
import { Button, SegmentedControl } from '@/design-system/primitives';
import type { RuntimePolicy } from '@/features/providers';
import type { AgentView } from '@/services';
import { cn } from '@/shared/lib/cn';
import { audienceReview, updateApprovals } from '../lib/external-access';
import { audiences } from '../lib/permissions';
import { AudienceReview, ExternalSummary } from './AudienceReview';

const audienceIcons: Record<AgentPermissions['audience'], LucideIcon> = {
  'only-me': Lock,
  workspace: Users,
  anyone: Link2,
};

interface Props {
  agent: AgentView;
  policy: RuntimePolicy;
  dirty?: boolean;
  compact?: boolean;
  onCloseAudience?: (() => void) | undefined;
  patch: (
    next: Partial<
      Pick<
        AgentView,
        'permissions' | 'externalMemory' | 'externalKnowledge' | 'externalRuntimeAcks'
      >
    >,
  ) => void;
}

function blockedReason(policy: RuntimePolicy, hasRows: boolean, dirty?: boolean) {
  if (dirty) return 'providers:policy.saveFirst';
  if (!policy.local) return 'providers:policy.desktop';
  if (policy.checking || !policy.view || (policy.view.external.ackRequired && !hasRows))
    return 'providers:policy.unavailable';
}

export function ExternalAccess({ agent, policy, dirty, compact, patch, onCloseAudience }: Props) {
  const { t } = useTranslation('agents');
  const [review, setReview] = useState<string>();
  const [dismissed, setDismissed] = useState<string>();
  const { view, local } = policy;
  const { permissions } = agent;
  const active = permissions.audience === 'anyone';
  const { entry, saved, missing, signature } = audienceReview(agent, view);
  const reason = blockedReason(policy, !!entry, dirty);
  const blocked = reason && t(reason);
  const auto = active && (!!onCloseAudience || (missing && dismissed !== signature));
  const close = () => {
    setReview(undefined);
    setDismissed(signature);
    onCloseAudience?.();
  };
  const disabled = (value: AgentPermissions['audience']) =>
    (value === 'anyone' && !!blocked) ||
    (!local && audiences.indexOf(value) > audiences.indexOf(permissions.audience));
  const choose = (audience: AgentPermissions['audience']) => {
    if (disabled(audience)) return;
    if (audience !== 'anyone') {
      patch({ permissions: { ...permissions, audience } });
      return;
    }
    setReview(signature);
  };
  if (compact && !active) return null;
  return (
    <div className={cn('flex flex-col gap-3 text-sm', !compact && 'mt-4')}>
      {!compact && (
        <>
          <h3 className="text-fg-muted">{t('permissions.audience')}</h3>
          <SegmentedControl<AgentPermissions['audience']>
            value={permissions.audience}
            onValueChange={choose}
            aria-label={t('permissions.audience')}
            className="self-start"
            options={audiences.map((value) => {
              const Icon = audienceIcons[value];
              return {
                value,
                label: t('permissions.audiences.' + value + '.label'),
                icon: <Icon strokeWidth={1.75} />,
                disabled: disabled(value),
                disabledHint: blocked,
              };
            })}
          />
          <p className="text-sm text-fg-muted">
            {t('permissions.audiences.' + permissions.audience + '.description')}
          </p>
        </>
      )}
      {active && (
        <>
          {!compact && <ExternalSummary agent={agent} entry={entry} />}
          {missing && <p className="text-xs text-warning">{t('external.missing')}</p>}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={!!blocked}
              onClick={() => setReview(signature)}
            >
              {t('external.review')}
            </Button>
            {!compact && saved.length > 0 && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  close();
                  patch({ externalRuntimeAcks: [] });
                }}
              >
                {t('external.reset')}
              </Button>
            )}
          </div>
        </>
      )}
      {blocked && <p className="text-xs text-fg-secondary">{blocked}</p>}
      {!blocked && (review === signature || auto) && (
        <AudienceReview
          key={signature}
          agent={agent}
          entry={entry}
          close={close}
          onSave={(externalMemory, externalKnowledge) => {
            close();
            patch({
              permissions: { ...permissions, audience: 'anyone' },
              externalKnowledge,
              externalMemory,
              externalRuntimeAcks: updateApprovals(saved, entry),
            });
          }}
        />
      )}
    </div>
  );
}
