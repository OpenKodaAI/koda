import { UserPlus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Agent } from '@/domain';
import { Badge, Button, ConfirmDialog, Timestamp } from '@/design-system/primitives';
import { ON_THIS_COMPUTER } from '@/services/principal';
import { runCommand } from '@/services/data/hooks';
import type { OutputOf } from '@/services/procedures';
import { PairDialog } from './PairDialog';

type Person = OutputOf<'bridge.pairings'>['pairings'][number];

interface Props {
  accountId: OutputOf<'bridge.pairings'>['settings']['accountId'];
  people: Person[];
  agent: Agent | undefined;
}

/** At most 20 people for an account (`BRIDGE_LIMITS`). The names come from the service. */
export function PairedPeople({ accountId, people, agent }: Props) {
  const { t } = useTranslation('integrations');
  const [pairing, setPairing] = useState(false);
  const [leaving, setLeaving] = useState<Person>();
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h4 className="font-medium">{t('bridge.people')}</h4>
        {ON_THIS_COMPUTER ? (
          <Button
            size="sm"
            variant="secondary"
            icon={<UserPlus strokeWidth={1.75} />}
            onClick={() => setPairing(true)}
          >
            {t('bridge.pair')}
          </Button>
        ) : (
          <span className="text-xs text-fg-muted">{t('bridge.pairAtComputer')}</span>
        )}
      </div>
      {people.length === 0 ? (
        <p className="text-fg-muted">{t('bridge.nobody')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {people.map((person) => {
            const name = person.label || person.externalUserId;
            return (
              <li key={person.externalUserId} className="flex items-center gap-2 py-2">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">{name}</span>
                  <span className="text-xs text-fg-muted">
                    {t('bridge.pairedAt')} <Timestamp date={person.pairedAt} />
                  </span>
                </span>
                <Badge>{t(person.isOwner ? 'bridge.me' : 'bridge.someoneElse')}</Badge>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t('bridge.unpairName', { name })}
                  onClick={() => setLeaving(person)}
                >
                  {t('bridge.unpair')}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <PairDialog accountId={accountId} agent={agent} open={pairing} onOpenChange={setPairing} />
      <ConfirmDialog
        open={leaving !== undefined}
        onOpenChange={(open) => !open && setLeaving(undefined)}
        title={t('bridge.unpairTitle', { name: leaving?.label || leaving?.externalUserId })}
        description={t('bridge.unpairDescription')}
        confirmLabel={t('bridge.unpair')}
        cancelLabel={t('common:actions.cancel')}
        tone="danger"
        onConfirm={async () => {
          if (!leaving) return;
          const { externalUserId } = leaving;
          await runCommand('bridge.unpair', { accountId, externalUserId }).catch(() => undefined);
        }}
      />
    </div>
  );
}
