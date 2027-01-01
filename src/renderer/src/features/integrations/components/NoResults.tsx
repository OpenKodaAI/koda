import { Plus, Send } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Mascot } from '@/design-system/mascots';
import { Button, EmptyState } from '@/design-system/primitives';
import { useIntegrations } from '../store';

export interface NoResultsProps {
  query: string;
}

const mascot = {
  seed: 'integrations-empty',
  shape: 'bean',
  hue: 'sky',
  accessory: 'none',
} as const;

/** Search with nothing in the catalog: offer to request it or add it as an MCP server. */
export function NoResults({ query }: NoResultsProps) {
  const { t } = useTranslation('integrations');
  const setMcpDialogOpen = useIntegrations((state) => state.setMcpDialogOpen);
  const name = query.trim();
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

  return (
    <EmptyState
      icon={<Mascot spec={mascot} mood="thinking" size="xl" />}
      title={t('noResults.title', { query: name })}
      description={t('noResults.description')}
      action={
        <div className="flex items-center gap-2">
          <Button variant="secondary" icon={<Send strokeWidth={1.75} />} asChild>
            <a
              href="https://github.com/OpenKodaAI/koda/issues/new"
              target="_blank"
              rel="noreferrer"
            >
              {t('noResults.request')}
            </a>
          </Button>
          <Button
            variant="primary"
            icon={<Plus strokeWidth={1.75} />}
            onClick={() => setMcpDialogOpen(true, slug)}
          >
            {t('noResults.addMcp')}
          </Button>
        </div>
      }
    />
  );
}
