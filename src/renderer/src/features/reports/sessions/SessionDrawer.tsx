import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ModelIcon } from '@/design-system/brands';
import { AgentAvatar } from '@/design-system/mascots';
import { Button, Drawer, KeyValue, Timestamp } from '@/design-system/primitives';
import type { SessionUsageRow } from '@/services';
import { formatDuration } from '@/shared/lib/format';
import { roleLabel } from '@/shared/lib/role-label';
import { useFormatters } from '../lib/use-formatters';
import type { Names } from '../lib/use-names';
import { SessionStatusBadge } from './SessionStatusBadge';
import { SessionSteps } from './SessionSteps';

export interface SessionDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  session?: SessionUsageRow;
  names: Names;
}

/** Side sheet with a session's totals and what each step used. */
export function SessionDrawer({ open, onOpenChange, session, names }: SessionDrawerProps) {
  const { t } = useTranslation('reports');
  const f = useFormatters();
  const agent = session && names.agent(session.agentId);

  return (
    <Drawer
      open={open && Boolean(session)}
      onOpenChange={onOpenChange}
      width={460}
      title={session?.title}
      description={
        session
          ? t('sessions.drawer.description', { agent: names.agentName(session.agentId) })
          : undefined
      }
      closeLabel={t('common:actions.close')}
      bodyClassName="flex flex-col gap-5"
      footer={
        agent ? (
          <Button asChild variant="secondary" size="sm">
            <Link to={`/agents/${agent.id}`}>
              {t('sessions.drawer.openAgent', { agent: agent.name })}
            </Link>
          </Button>
        ) : null
      }
    >
      {session ? (
        <>
          <div className="flex items-center gap-3 rounded-lg border border-line bg-surface p-3">
            {agent ? <AgentAvatar agent={agent} size="lg" showStatus={false} label={null} /> : null}
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="text-2xl font-semibold tracking-tight text-fg tabular">
                {t('sessions.drawer.billed', { cost: f.cost(session.billedUsd) })}
              </span>
              {session.equivalentUsd === 0 ? null : (
                <span className="text-xs text-fg-secondary tabular">
                  {t('stats.equivalent', { cost: f.cost(session.equivalentUsd) })}
                </span>
              )}
            </div>
            <SessionStatusBadge status={session.status} />
          </div>
          <KeyValue
            divided
            items={[
              {
                label: t('sessions.columns.agent'),
                value: agent
                  ? `${agent.name} · ${roleLabel(agent.role)}`
                  : names.agentName(session.agentId),
              },
              {
                label: t('sessions.columns.model'),
                value: (
                  <span className="inline-flex items-center gap-1.5">
                    {session.modelId ? (
                      <ModelIcon
                        model={session.modelId.slice(session.modelId.indexOf(':') + 1)}
                        size={14}
                        label={null}
                        color
                      />
                    ) : null}
                    {names.modelName(session.modelId)}
                  </span>
                ),
              },
              {
                label: t('sessions.columns.started'),
                value: <Timestamp date={session.startedAt} className="text-fg" />,
              },
              {
                label: t('sessions.columns.duration'),
                value: formatDuration(session.durationSeconds),
                mono: true,
              },
              { label: t('sessions.columns.tokens'), value: f.tokens(session.tokens), mono: true },
            ]}
          />
          <SessionSteps sessionId={session.id} />
        </>
      ) : null}
    </Drawer>
  );
}
