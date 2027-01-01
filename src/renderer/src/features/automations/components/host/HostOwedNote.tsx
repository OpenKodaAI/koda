import { useTranslation } from 'react-i18next';
import { useHostName } from '@/features/hosts';
import type { HostInstall } from '@/services';
import { cn } from '@/shared/lib/cn';
import { owedKey } from '../../lib/host-install';

/** What the host of an automation has not heard yet (L18 §5.13.6). Nothing when it knows all. */
export function HostOwedNote({
  install,
  className,
}: {
  install: HostInstall | undefined;
  className?: string;
}) {
  const { t } = useTranslation('automations');
  const nameOf = useHostName();
  const key = owedKey(install);
  return key && install ? (
    <p role="status" className={cn('text-xs text-warning', className)}>
      {t(key, { host: nameOf(install.hostId) })}
    </p>
  ) : null;
}
