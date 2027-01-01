import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { useQuery } from '@/services';
import { Skeleton, Switch } from '@/design-system/primitives';
import { useDraft } from '../store/draft-context';
import { KnowledgeBlock } from '../common/KnowledgeBlock';
import { KnowledgeCitation } from '../common/KnowledgeCitation';
import { Retry } from '../common/Retry';
import { SectionFrame } from './SectionFrame';
import { SettingRow } from './SettingRow';

export function KnowledgeSection() {
  const { t } = useTranslation('agents');
  const draft = useDraft((state) => state.draft);
  const set = useDraft((state) => state.set);
  const autoId = useId();
  const agentId = draft.coreId;
  const items = useQuery('knowledge.list', { agentId });
  const [params] = useSearchParams();
  const item = params.get('item'),
    chunk = params.get('chunk');
  return (
    <SectionFrame section="knowledge">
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
      <SettingRow
        title={<label htmlFor={autoId}>{t('indexing.auto')}</label>}
        info={t('indexing.autoHint')}
        control={
          <Switch
            id={autoId}
            checked={draft.knowledgeAutoInject ?? false}
            onCheckedChange={(on) => set('knowledgeAutoInject', on)}
          />
        }
      />
    </SectionFrame>
  );
}
