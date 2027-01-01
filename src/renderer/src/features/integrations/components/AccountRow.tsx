import { Activity, Ellipsis, RefreshCw, Star, Unplug, Users } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Agent, Integration } from '@/domain';
import type { AccountView as IntegrationAccount } from '@/services/integrations';
import { useBlobUrl } from '@/services/use-blob-url';
import { changeIntegration } from '../lib/commands';
import { useIntegrations } from '../store';
import { AgentStack } from '@/design-system/mascots';
import {
  Avatar,
  Button,
  IconButton,
  Menu,
  MenuItem,
  MenuSeparator,
  Timestamp,
} from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';

export interface AccountRowProps {
  integration: Integration;
  account: IntegrationAccount;
  agents: Agent[];
  /** Pointed at by a deep link: tinted so it stands out from the other accounts. */
  highlighted?: boolean;
  onReconnect: () => void;
  onSetDefault: () => void;
  onChooseAgents: () => void;
  onDisconnect: () => void;
}

const icon = { strokeWidth: 1.75 } as const;

/** One signed-in account: who it is, whether it is the default, which agents use it. */
export function AccountRow({
  integration,
  account,
  agents,
  highlighted = false,
  onReconnect,
  onSetDefault,
  onChooseAgents,
  onDisconnect,
}: AccountRowProps) {
  const { t } = useTranslation('integrations');
  const avatar = useBlobUrl(
    account.avatarBlobId ? 'koda-blob://' + account.avatarBlobId : undefined,
  );
  const changed = account.statusReason?.key === 'integrations.vendor_auth_changed';
  const retry = changed
    ? () => useIntegrations.getState().setMcpDialogOpen(true, integration.id)
    : onReconnect;
  const retryLabel = t(changed ? 'noResults.addMcp' : 'attention.reconnect');
  const users = agents.filter((agent) => account.agentIds.includes(agent.id));
  const broken = account.status !== 'connected';

  return (
    <li
      data-account={account.id}
      data-highlighted={highlighted || undefined}
      className={cn(
        'flex min-h-14 items-center gap-3 py-2.5',
        // A ring only: a tinted fill would drop the muted text below AA.
        highlighted && '-mx-2 rounded-md px-2 ring-1 ring-info-line',
      )}
    >
      <Avatar name={account.name} src={avatar.url} size="lg" />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-base">
          {account.name}
          {account.isDefault ? (
            <span className="ml-1.5 text-sm text-fg-muted">{t('accounts.default')}</span>
          ) : null}
        </span>
        <span className="flex min-w-0 items-center gap-1 text-sm text-fg-muted">
          <span className="truncate">{account.handle}</span>
          <span aria-hidden>·</span>
          {broken ? (
            <span className="shrink-0 text-warning">{t(`accounts.status.${account.status}`)}</span>
          ) : (
            <span className="shrink-0">
              {t('accounts.since')} <Timestamp date={account.connectedAt} className="text-sm" />
            </span>
          )}
        </span>
      </div>
      {broken ? (
        <Button size="sm" variant="secondary" icon={<RefreshCw {...icon} />} onClick={retry}>
          {retryLabel}
        </Button>
      ) : users.length ? (
        <button
          type="button"
          onClick={onChooseAgents}
          className="rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {/* Named by the hidden sentence, not aria-label: the stack's "+2" is visible text. */}
          <span aria-hidden>
            <AgentStack
              agents={users}
              size="sm"
              max={3}
              ringClassName="ring-overlay"
              surfaceClassName="bg-overlay"
              label={null}
            />
          </span>
          <span className="sr-only">
            {t('accounts.agentsLabel', { count: users.length, account: account.handle })}
          </span>
        </button>
      ) : (
        <Button size="sm" variant="ghost" onClick={onChooseAgents}>
          {t('accounts.noAgents')}
        </Button>
      )}
      <Menu
        align="end"
        trigger={
          <IconButton label={t('accounts.actions', { account: account.handle })} size="sm">
            <Ellipsis {...icon} />
          </IconButton>
        }
      >
        {!account.isDefault ? (
          <MenuItem icon={<Star {...icon} />} onSelect={onSetDefault}>
            {t('accounts.setDefault')}
          </MenuItem>
        ) : null}
        <MenuItem icon={<Users {...icon} />} onSelect={onChooseAgents}>
          {t('accounts.chooseAgents')}
        </MenuItem>
        <MenuItem
          icon={<Activity {...icon} />}
          onSelect={() =>
            void changeIntegration('integrations.checkAccount', {
              id: integration.id,
              accountId: account.id,
            })
          }
        >
          {t('core.check')}
        </MenuItem>
        <MenuItem icon={<RefreshCw {...icon} />} onSelect={retry}>
          {retryLabel}
        </MenuItem>
        <MenuSeparator />
        <MenuItem tone="danger" icon={<Unplug {...icon} />} onSelect={onDisconnect}>
          {t('accounts.disconnect', { name: integration.name })}
        </MenuItem>
      </Menu>
    </li>
  );
}
