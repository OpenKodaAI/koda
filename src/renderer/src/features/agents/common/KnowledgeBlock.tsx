import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { KnowledgeItem } from '@/domain';
import { runCommand } from '@/services';
import { KnowledgeAdd } from './KnowledgeAdd';
import { KnowledgeFiles } from './KnowledgeFiles';
import { KnowledgeDetails } from './KnowledgeDetails';
import { connectedSources, type KnowledgeSourceBrand } from '../lib/knowledge';
import { ConnectSourceDialog } from './ConnectSourceDialog';
import { KnowledgeRow } from './KnowledgeRow';

import { SourceTiles } from './SourceTiles';

export interface KnowledgeBlockProps {
  items: KnowledgeItem[];
  agentId?: string;
  wizardModelId?: string;
  onChange?: (items: KnowledgeItem[]) => void;
  size?: 'sm' | 'md';
  /** Offer a link to Integrations after the source tiles. */
  showMoreSources?: boolean;
}

/**
 * Everything an agent can read: upload documents, add links, connect a tool as a source, and the
 * list of what is already there. Shared by agent creation and the editor's Knowledge section.
 */
export function KnowledgeBlock({
  items,
  agentId,
  wizardModelId,
  onChange,
  size = 'md',
  showMoreSources = false,
}: KnowledgeBlockProps) {
  const { t } = useTranslation('agents');
  const headingId = useId();
  const [connecting, setConnecting] = useState<KnowledgeSourceBrand | null>(null);
  const [change, setChange] = useState<string>();
  const add = (next: KnowledgeItem[]) => onChange?.([...next, ...items]);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <KnowledgeFiles
          key={agentId}
          agentId={agentId}
          wizardModelId={wizardModelId}
          size={size}
          add={add}
        />
        {!agentId && <p className="text-xs text-fg-muted">{t('indexing.stagedHint')}</p>}
        <KnowledgeAdd agentId={agentId} add={add} />
      </div>

      <section className="flex flex-col gap-2" aria-labelledby={headingId}>
        <p id={headingId} className="text-sm font-medium">
          {t('knowledge.connect.title')}
        </p>
        <SourceTiles
          connected={connectedSources(items)}
          onConnect={(brand) => {
            setChange(undefined);
            setConnecting(brand);
          }}
          showMore={showMoreSources}
        />
      </section>

      {/* With nothing yet, the drop zone above says it already. */}
      {items.length === 0 ? null : (
        <ul
          aria-label={t('knowledge.listLabel')}
          className="divide-y divide-line rounded-lg border border-line bg-surface"
        >
          {items.map((item) => (
            <KnowledgeRow
              key={item.id}
              item={item}
              staged={!agentId}
              onRemove={() => {
                if (agentId)
                  void runCommand('knowledge.remove', { ids: [item.id] }).catch(() => undefined);
                else onChange?.(items.filter((o) => o.id !== item.id));
              }}
              onRetry={
                agentId
                  ? () => void runCommand('knowledge.retry', { id: item.id }).catch(() => undefined)
                  : undefined
              }
            >
              {agentId && (
                <KnowledgeDetails
                  item={item}
                  change={(brand) => {
                    setChange(item.id);
                    setConnecting(brand);
                  }}
                />
              )}
            </KnowledgeRow>
          ))}
        </ul>
      )}

      {connecting && (
        <ConnectSourceDialog
          brand={connecting}
          close={() => setConnecting(null)}
          agentId={agentId}
          itemId={change}
        />
      )}
    </div>
  );
}
