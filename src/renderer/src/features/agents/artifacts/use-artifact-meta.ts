import { useTranslation } from 'react-i18next';
import type { Artifact } from '@/domain';
import { useHostName } from '@/features/hosts';
import { formatBytes } from '@/shared/lib/format';
import { useDates } from '@/shared/preferences';
import { artifactAge } from './thumbnail';
import { useFormatLabel } from './use-format-label';

/** "Word · 180 KB · 2h ago": format, size and age on one meta line, and that a host has it. */
export function useArtifactMeta(): (artifact: Artifact, now?: Date) => string {
  const { t } = useTranslation('agents');
  const dates = useDates();
  const format = useFormatLabel();
  const hostName = useHostName();
  return (artifact, now = new Date()) => {
    const age = artifactAge(artifact.updatedAt, now);
    const when =
      age.unit === 'date'
        ? dates.timeOrDay(artifact.updatedAt, now)
        : age.unit === 'now'
          ? t('artifacts.age.now')
          : t(`artifacts.age.${age.unit}`, { count: age.count });
    return [
      format(artifact),
      formatBytes(artifact.sizeBytes),
      when,
      ...(artifact.onHost ? [t('artifacts.onHost', { host: hostName(artifact.hostId) })] : []),
    ].join(' · ');
  };
}
