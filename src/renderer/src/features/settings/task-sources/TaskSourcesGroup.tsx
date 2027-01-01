import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link as RouterLink } from 'react-router';
import { MascotLoader } from '@/design-system/mascots';
import { Button, ComingSoon, ConfirmDialog, toast } from '@/design-system/primitives';
import { useCommand, useQuery } from '@/services';
import { SettingGroup } from '../components/SettingGroup';
import { isRowVisible, useSettingsSearch } from '../lib/search-context';
import { useDialogTrigger } from '../lib/use-dialog-trigger';
import { AddSourceDialog } from './AddSourceDialog';
import { EditSourceDialog } from './EditSourceDialog';
import type { SourceLink } from './source-draft';
import { SourceNotice } from './SourceNotice';
import { SourceRow } from './SourceRow';
import { SERVICE, useTrackers } from './use-trackers';

/** Settings → Tasks → Sources: the Linear teams and Jira projects whose issues are tasks. */
export function TaskSourcesGroup() {
  const { t } = useTranslation('settings');
  const search = useSettingsSearch();
  const list = useQuery('taskSources.list', {});
  const accounts = useTrackers();
  const update = useCommand('taskSources.update');
  const sync = useCommand('taskSources.syncNow');
  const drop = useCommand('taskSources.remove');
  /** Which dialog is open; the number gives each opening a fresh draft. */
  const [adding, setAdding] = useState({ open: false, turn: 0 });
  const [editing, setEditing] = useState<{ id: string; open: boolean; turn: number }>();
  const [removing, setRemoving] = useState<{ link: SourceLink; open: boolean }>();
  const addButton = useDialogTrigger(adding.open);

  if (!isRowVisible(search, 'taskSources')) return null;

  const links = list.data ?? [];
  const connected = accounts.filter((account) => account.connected);
  const accountOf = (link: SourceLink) => accounts.find((item) => item.id === link.accountId);
  const edited = links.find((link) => link.id === editing?.id);

  const remove = async () => {
    if (!removing || !(await drop.run({ id: removing.link.id }))) return;
    toast({
      tone: 'success',
      title: t('taskSources.toasts.removed', { name: removing.link.scopeName }),
    });
  };
  const syncNow = async (link: SourceLink) => {
    if (await sync.run({ id: link.id }))
      toast({ title: t('taskSources.toasts.syncing', { name: link.scopeName }) });
  };

  const add =
    connected.length > 0 ? (
      <Button
        ref={addButton}
        size="sm"
        variant="secondary"
        icon={<Plus strokeWidth={1.75} />}
        onClick={() => setAdding(({ turn }) => ({ open: true, turn: turn + 1 }))}
      >
        {t('taskSources.add')}
      </Button>
    ) : null;

  let content;
  if (list.status === 'unavailable') content = <ComingSoon />;
  else if (list.status === 'error')
    content = (
      <div className="py-3">
        <SourceNotice error={list.error} onRetry={() => void list.refetch()} />
      </div>
    );
  else if (!list.data) content = <MascotLoader variant="inline" className="py-3" />;
  else if (links.length === 0)
    content = (
      <div className="flex flex-col items-start gap-3 py-4">
        <p className="text-sm text-fg-muted">
          {t(add ? 'taskSources.empty' : 'taskSources.connectFirst')}
        </p>
        {add ?? (
          <Button asChild size="sm" variant="secondary">
            <RouterLink to="/integrations">{t('taskSources.openIntegrations')}</RouterLink>
          </Button>
        )}
      </div>
    );
  else
    content = links.map((link) => (
      <SourceRow
        key={link.id}
        link={link}
        account={accountOf(link)}
        onEdit={() =>
          setEditing((now) => ({ id: link.id, open: true, turn: (now?.turn ?? 0) + 1 }))
        }
        onPause={(paused) => void update.run({ id: link.id, patch: { paused } })}
        onSync={() => void syncNow(link)}
        onRemove={() => setRemoving({ link, open: true })}
      />
    ));

  const gone = removing?.link;
  const unsent = gone ? gone.pendingPushes + gone.conflicts : 0;
  return (
    <>
      <SettingGroup
        id="taskSources"
        description={t('taskSources.intro')}
        action={links.length > 0 ? add : undefined}
      >
        {content}
      </SettingGroup>
      <AddSourceDialog
        key={`add-${adding.turn}`}
        accounts={connected}
        open={adding.open}
        onOpenChange={(open) => setAdding((now) => ({ ...now, open }))}
      />
      {edited && editing ? (
        <EditSourceDialog
          key={`edit-${editing.turn}`}
          link={edited}
          account={accountOf(edited)}
          open={editing.open}
          onOpenChange={(open) => setEditing({ ...editing, open })}
        />
      ) : null}
      {gone ? (
        <ConfirmDialog
          open={removing.open}
          onOpenChange={(open) => setRemoving({ link: gone, open })}
          title={t('taskSources.removeTitle', { name: gone.scopeName })}
          description={[
            t('taskSources.removeHint', { service: SERVICE[gone.source] }),
            unsent ? t('taskSources.removePending', { count: unsent }) : '',
          ]
            .join(' ')
            .trim()}
          confirmLabel={t('taskSources.remove')}
          cancelLabel={t('common:actions.cancel')}
          onConfirm={remove}
        />
      ) : null}
    </>
  );
}
