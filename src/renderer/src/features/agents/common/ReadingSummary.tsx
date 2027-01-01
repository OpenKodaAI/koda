import { useTranslation } from 'react-i18next';
import type { KnowledgeItem } from '@/domain';

export function ReadingSummary({ item, name = false }: { item: KnowledgeItem; name?: boolean }) {
  const { t } = useTranslation('agents');
  const route =
    item.readImages === 'model' && item.ocrModelId
      ? t('indexing.stagedRemote', { model: item.ocrModelId })
      : item.readImages === 'local'
        ? t('indexing.stagedOcr')
        : null;
  const transcript = item.transcribeMedia ? t('indexing.transcribe') : null;
  if (!route && !transcript) return null;
  return (
    <span className="text-xs break-all text-fg-secondary">
      {name && (
        <>
          <bdi>{item.name}</bdi> ·{' '}
        </>
      )}
      {[route, transcript].filter(Boolean).join(' · ')}
    </span>
  );
}
