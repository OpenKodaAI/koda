import { CirclePause, CirclePlay, Copy, Ellipsis, FileText, RotateCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { McpServer } from '@/domain';
import {
  ConfirmDialog,
  IconButton,
  Menu,
  MenuItem,
  MenuSeparator,
  toast,
} from '@/design-system/primitives';
import { isManaged, useServerOwner } from '../lib/managed';
import { useMcpActivation } from '../lib/mcp-activation';
import { useCommand, type OutputOf } from '@/services';

type Flags = Pick<
  OutputOf<'mcp.getServer'>,
  'enabled' | 'origin' | 'attention' | 'scope' | 'sandboxed' | 'accountId'
>;
export type ServerRow = McpServer &
  Partial<Flags> & {
    hostId?: string;
    starting?: boolean;
    errorRef?: OutputOf<'mcp.getServer'>['error'];
  };
export type Panel = 'review' | 'edit' | 'signIn' | 'runtime';
export interface McpRowMenuProps {
  server: ServerRow;
  onViewLog: (server: McpServer) => void;
  open: (panel: Panel) => void;
}
const icon = { strokeWidth: 1.75 } as const;
export function McpRowMenu({ server, onViewLog, open }: McpRowMenuProps) {
  const { t } = useTranslation('integrations');
  const { id, name, enabled, attention } = server;
  const managed = isManaged(server);
  const [confirming, setConfirming] = useState(false);
  const restart = useCommand('mcp.restart');
  const remove = useCommand('mcp.removeServer');
  const activation = useMcpActivation();
  const start = useCommand('mcp.start');
  const stop = useCommand('mcp.stop');
  const stopped = server.status === 'stopped';
  async function power() {
    if (stopped && (!enabled || attention === 'consent')) return open('review');
    await (stopped ? start : stop).run({ id });
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(server.endpoint);
      toast({ title: t('toast.copied') });
    } catch {
      toast({ title: t('mcpManage.failed') });
    }
  }
  return (
    <>
      <Menu
        align="end"
        trigger={
          <IconButton label={t('mcp.actions', { name })} size="sm">
            <Ellipsis {...icon} />
          </IconButton>
        }
      >
        <MenuItem onSelect={() => open('review')}>{t('mcpManage.review')}</MenuItem>
        {managed ? (
          <OwnerMenu accountId={server.accountId} />
        ) : (
          <>
            {server.transport === 'http' && (
              <MenuItem onSelect={() => open('signIn')}>{t('mcpManage.signIn')}</MenuItem>
            )}
            <MenuItem onSelect={() => open('edit')}>{t('mcpManage.edit')}</MenuItem>
          </>
        )}
        <MenuItem
          icon={stopped ? <CirclePlay {...icon} /> : <CirclePause {...icon} />}
          onSelect={() => void power()}
        >
          {t(stopped ? 'mcpRow.start' : 'mcpRow.stop')}
        </MenuItem>
        <MenuItem
          icon={<RotateCw {...icon} />}
          disabled={!enabled || attention === 'consent'}
          onSelect={async () => {
            if (await restart.run({ id }))
              toast({ tone: 'success', title: t('toast.mcpRestarted', { name }) });
          }}
        >
          {t('mcp.restart')}
        </MenuItem>
        {!managed && (
          <MenuItem onSelect={() => (enabled ? void activation.disable(id) : open('review'))}>
            {t(enabled ? 'common:actions.disable' : 'common:actions.enable')}
          </MenuItem>
        )}
        <MenuItem icon={<FileText {...icon} />} onSelect={() => onViewLog(server)}>
          {t('mcp.viewLog')}
        </MenuItem>
        <MenuItem icon={<Copy {...icon} />} onSelect={() => void copy()}>
          {t('mcp.copyEndpoint')}
        </MenuItem>
        {!managed && (
          <>
            <MenuSeparator />
            <MenuItem
              icon={<Trash2 {...icon} />}
              tone="danger"
              onSelect={() => setConfirming(true)}
            >
              {t('common:actions.remove')}
            </MenuItem>
          </>
        )}
      </Menu>
      <ConfirmDialog
        open={!managed && confirming}
        onOpenChange={setConfirming}
        title={t('mcp.removeTitle', { name })}
        description={t('mcp.removeDescription')}
        confirmLabel={t('common:actions.remove')}
        cancelLabel={t('common:actions.cancel')}
        tone="danger"
        onConfirm={async () => {
          if (await remove.run({ id })) toast({ title: t('toast.mcpRemoved', { name }) });
        }}
      />
    </>
  );
}

function OwnerMenu({ accountId }: { accountId?: string }) {
  const { t } = useTranslation('integrations');
  const { owner } = useServerOwner(accountId);
  return (
    <>
      <MenuItem disabled={!owner} onSelect={owner?.manage}>
        {t('mcpManage.manageAccount')}
      </MenuItem>
      <MenuItem disabled={!owner} onSelect={owner?.reconnect}>
        {t(owner?.alternative ? 'noResults.addMcp' : 'attention.reconnect')}
      </MenuItem>
    </>
  );
}
