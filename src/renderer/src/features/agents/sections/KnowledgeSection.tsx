import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { useQuery } from '@/services';
import { InfoTip, Skeleton, Switch } from '@/design-system/primitives';
import { formatBytes } from '@/shared/lib/format';
import { useDraft } from '../store/draft-context';
import { KnowledgeBlock } from '../common/KnowledgeBlock';
import { KnowledgeCitation } from '../common/KnowledgeCitation';
import { Retry } from '../common/Retry';
import { SectionFrame } from './SectionFrame';

export function KnowledgeSection() {
  const { t } = useTranslation('agents');
  const draft = useDraft((state) => state.draft);
  const set = useDraft((state) => state.set);
  const autoId = useId();
  const agentId = draft.coreId;
  const items = useQuery('knowledge.list', { agentId });
  const storage = useQuery('agents.storage', { id: agentId });
  const [params] = useSearchParams();
  const item = params.get('item'),
    chunk = params.get('chunk');
  return (
    <SectionFrame
      section="knowledge"
      actions={
        <span className="flex items-center gap-2 text-sm text-fg-secondary">
          <label htmlFor={autoId}>{t('indexing.auto')}</label>
          <InfoTip>{t('indexing.autoHint')}</InfoTip>
          <Switch
            id={autoId}
            checked={draft.knowledgeAutoInject ?? false}
            onCheckedChange={(on) => set('knowledgeAutoInject', on)}
          />
        </span>
      }
    >
      {item && chunk && /^\d+$/.test(chunk) && (
        <KnowledgeCitation
          key={item + ':' + chunk}
          itemId={item}
          chunk={Number(chunk)}
          label={t('indexing.show')}
          initialOpen
        />
      )}
      {items.data ? (
        <KnowledgeBlock agentId={agentId} items={items.data} showMoreSources />
      ) : items.status === 'loading' ? (
        <Skeleton lines={5} />
      ) : (
        <Retry retry={items.refetch} />
      )}
      {storage.data && storage.data.usedBytes !== null && storage.data.breakdown.knowledge > 0 && (
        <p className="text-xs text-fg-muted">
          {t('knowledge.storage')} · {formatBytes(storage.data.breakdown.knowledge)}
        </p>
      )}
    </SectionFrame>
  );
}
