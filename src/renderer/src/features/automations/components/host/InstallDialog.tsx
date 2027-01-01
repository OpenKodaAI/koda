import { useTranslation } from 'react-i18next';
import { Button, Dialog, Skeleton } from '@/design-system/primitives';
import {
  useCommand,
  useQuery,
  type CoreAutomation,
  type HostCopies,
  type HostView,
} from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { HostCopiesList } from './HostCopiesList';

export interface InstallDialogProps {
  automation: Pick<CoreAutomation, 'id' | 'name'>;
  host: HostView;
  onClose: () => void;
}

/** What goes to the host, before the person says yes to it (L18 §5.13.6, R5135). */
export function InstallDialog({ automation, host, onClose }: InstallDialogProps) {
  const { t } = useTranslation('automations');
  const { id, name } = automation;
  const hostId = host.id as `hst_${string}`;
  const copies = useQuery('automations.hostCopies', { id, hostId });
  const { data: detail, error: unread } = useQuery('hosts.get', { id: hostId });
  const install = useCommand('automations.installOnHost');
  const confirm = async (all: HostCopies) => {
    const copyKnowledge = all.knowledge.some(({ onHosts }) => onHosts);
    if (await install.run({ id, hostId, copyKnowledge })) onClose();
  };
  const { data, error } = copies;
  const failed = install.error ?? (data && detail ? undefined : (error ?? unread));
  const days = detail?.maxOfflineDays;
  return (
    <Dialog
      open
      onOpenChange={onClose}
      busy={install.state === 'pending'}
      title={t('host_copies.title', { name, host: host.name })}
      description={
        // How long it goes on there is a part of the yes, so nothing is said before it is known.
        !detail
          ? undefined
          : days
            ? t('host_copies.lease', { host: host.name, count: days })
            : t('host_copies.noLease', { host: host.name })
      }
      closeLabel={t('common:actions.close')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common:actions.cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={!data || !detail || data.refusal !== undefined}
            loading={install.state === 'pending'}
            onClick={() => data && void confirm(data)}
          >
            {t('host_copies.confirm')}
          </Button>
        </>
      }
    >
      {data && detail ? (
        <HostCopiesList copies={data} host={host.name} />
      ) : failed ? null : (
        <Skeleton lines={4} />
      )}
      {data?.refusal ? (
        <p role="alert" className="text-sm text-danger">
          {t(`host_copies.refusal.${data.refusal}`, { host: host.name })}
        </p>
      ) : null}
      {failed ? (
        <p role="alert" className="text-sm text-danger">
          {translateMessage(failed.messageRef)}
        </p>
      ) : null}
    </Dialog>
  );
}
