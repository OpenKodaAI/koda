import { useTranslation } from 'react-i18next';
import { Skeleton } from '@/design-system/primitives';
import { useConnection, useQuery } from '@/services';
import { ConnectHost } from './ConnectHost';
import { HostRuntimes } from './HostRuntimes';

/** Node and uv of one host, for a screen that is not about the host (L24b §5.34). */
export function HostRuntimesOf({ id }: { id: string }) {
  const { t } = useTranslation('hosts');
  const { capabilities } = useConnection();
  const { data, status } = useQuery('hosts.get', { id: id as `hst_${string}` });
  if (!data)
    return status === 'loading' ? (
      <Skeleton lines={2} />
    ) : (
      <p role="alert" className="text-xs text-danger">
        {t('detailsFailed')}
      </p>
    );
  // Only the computer that owns the host installs something there.
  if (capabilities?.has('hosts.installRuntime') === false) return null;
  return (
    <>
      <HostRuntimes host={data} />
      <ConnectHost id={id} />
    </>
  );
}
