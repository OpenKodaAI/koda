import { ShieldAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Conversation } from '@/domain';
import { Button, Popover } from '@/design-system/primitives';
import { coreEntityId, useQuery, type OutputOf } from '@/services';

type Session = OutputOf<'sessions.list'>[number];
type Approval = Pick<OutputOf<'approvals.get'>, 'sessionId' | 'conversationId'>;

export function SidebarWarning({ row }: { row: Conversation }) {
  const { t } = useTranslation('providers');
  if (!row.notEnforced?.length) return null;
  return (
    <ShieldAlert
      role="img"
      aria-label={t('policy.warning')}
      strokeWidth={1.75}
      className="size-3.5 shrink-0 text-warning"
    />
  );
}

export function ApprovalWarning({ approval }: { approval?: Approval | null }) {
  if (!approval?.conversationId || !approval.sessionId) return null;
  return <SessionWarning conversationId={approval.conversationId} sessionId={approval.sessionId} />;
}

interface SessionWarningProps {
  conversationId: string;
  sessionId?: string;
  header?: Conversation;
}
export function SessionWarning({ conversationId, sessionId, header }: SessionWarningProps) {
  const { t } = useTranslation('providers');
  const id = coreEntityId('cnv', conversationId) as Session['conversationId'];
  const { data } = useQuery('sessions.list', { conversationId: id });
  const session = data?.find(
    (s) => s.conversationId === id && (sessionId ? s.id === sessionId : s.status === 'active'),
  );
  const keys = session?.notEnforced ?? header?.notEnforced;
  if (!keys?.length) return null;
  const title = t('policy.warning');
  if (!header)
    return (
      <span className="flex items-center gap-1 text-xs text-warning">
        <ShieldAlert className="size-3.5" aria-hidden />
        {title}
      </span>
    );
  return (
    <Popover
      align="end"
      trigger={
        <Button
          variant="ghost"
          size="sm"
          className="shrink-0 text-warning"
          aria-label={title}
          icon={<ShieldAlert strokeWidth={1.75} />}
        >
          <span className="hidden @md:inline">{title}</span>
        </Button>
      }
      className="w-72"
    >
      <p className="mb-2 text-sm font-medium">{title}</p>
      <ul className="flex flex-col gap-1 text-xs text-fg-secondary">
        {[...new Set(keys)].map((key) => (
          <li key={key}>
            {/^[a-z_]+$/.test(key)
              ? t('runtime.guarantee.' + key + '.name', { defaultValue: key })
              : key}
          </li>
        ))}
      </ul>
    </Popover>
  );
}
