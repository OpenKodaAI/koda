import { useTranslation } from 'react-i18next';
import type { Artifact } from '@/domain';

/** "Google Sheets", "Word", "CSV"… — what the file is, in words. */
export function useFormatLabel(): (
  artifact: Pick<Artifact, 'type' | 'source' | 'extension'>,
) => string {
  const { t } = useTranslation('agents');
  return (artifact) =>
    artifact.source === 'plain'
      ? artifact.extension.toUpperCase()
      : t(`artifacts.formats.${artifact.source}.${artifact.type}`, {
          defaultValue: artifact.extension.toUpperCase(),
        });
}
