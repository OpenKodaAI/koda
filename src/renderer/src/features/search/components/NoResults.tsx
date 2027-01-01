import { useTranslation } from 'react-i18next';
import { AgentAvatar, Mascot, type AvatarAgent } from '@/design-system/mascots';
import { Button } from '@/design-system/primitives';
import type { MascotSpec } from '@/domain';

export interface NoResultsProps {
  query: string;
  /** The lead of the team, when there is one. */
  lead?: AvatarAgent | undefined;
  /** Asks the lead, or lets the person choose whom to ask. */
  onAsk: () => void;
}

const fallback: MascotSpec = { seed: 'search', shape: 'circle', hue: 'honey', accessory: 'none' };

/** Shown when nothing matches: a waiting mascot and a way out. */
export function NoResults({ query, lead, onAsk }: NoResultsProps) {
  const { t } = useTranslation('search');
  return (
    <div className="flex animate-fade-up flex-col items-center gap-3 px-6 py-8 text-center">
      <Mascot spec={lead?.mascot ?? fallback} mood="waiting" size="xl" />
      <div className="flex flex-col gap-1">
        <p className="text-sm font-medium text-fg">{t('noResults.title', { query })}</p>
        <p className="text-xs text-fg-muted">
          {t(lead ? 'noResults.hint' : 'noResults.hintNoLead')}
        </p>
      </div>
      <Button
        variant="secondary"
        size="sm"
        icon={
          lead ? (
            <AgentAvatar agent={lead} size={16} label={null} showStatus={false} animated={false} />
          ) : undefined
        }
        onClick={onAsk}
      >
        {lead ? t('noResults.askLead', { name: lead.name }) : t('noResults.newChat')}
      </Button>
    </div>
  );
}
