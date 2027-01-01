import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, ComingSoon, EmptyState, Skeleton } from '@/design-system/primitives';
import { Mascot } from '@/design-system/mascots';
import { useQuery } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { useDraft } from '../store/draft-context';
import { RoutineCard } from './RoutineCard';
import { RoutineDialog } from './RoutineDialog';
import { SectionFrame } from './SectionFrame';

/** The agent's routines (L18 §9). They are rows of their own: nothing here waits for Save. */
export function RoutinesSection() {
  const { t } = useTranslation('agents');
  const draft = useDraft((state) => state.draft);
  const agentId = draft.coreId;
  const routines = useQuery('routines.list', { agentId });
  /** `'new'`, or the id of the routine that is open. */
  const [editing, setEditing] = useState<string | null>(null);
  const add = () => setEditing('new');

  const body = () => {
    if (routines.status === 'unavailable') return <ComingSoon />;
    if (routines.data === undefined)
      return routines.error ? (
        <div role="alert">
          <EmptyState
            title={translateMessage(routines.error.messageRef)}
            action={
              <Button onClick={() => void routines.refetch()}>{t('common:actions.retry')}</Button>
            }
          />
        </div>
      ) : (
        <Skeleton className="h-32 w-full" />
      );
    if (routines.data.length === 0)
      return (
        <EmptyState
          icon={<Mascot spec={draft.mascot} mood="sleeping" size="xl" />}
          title={t('routines.emptyTitle')}
          description={t('routines.emptyHint', { name: draft.name })}
          action={
            <Button variant="primary" onClick={add}>
              {t('routines.new')}
            </Button>
          }
        />
      );
    return (
      <div className="divide-y divide-line rounded-lg border border-line bg-surface">
        {routines.data.map((routine) => (
          <RoutineCard
            key={routine.id}
            routine={routine}
            agentName={draft.name}
            onEdit={() => setEditing(routine.id)}
          />
        ))}
      </div>
    );
  };

  return (
    <SectionFrame
      section="routines"
      actions={
        // The empty state has the same action, larger.
        routines.data?.length === 0 ? null : (
          <Button
            size="sm"
            variant="secondary"
            icon={<Plus strokeWidth={1.75} />}
            onClick={add}
            disabled={routines.status === 'unavailable'}
          >
            {t('routines.new')}
          </Button>
        )
      }
    >
      {body()}
      <RoutineDialog agentId={agentId} editing={editing} onEditingChange={setEditing} />
    </SectionFrame>
  );
}
