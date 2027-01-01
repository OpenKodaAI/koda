import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import { Link } from 'react-router';
import { runCommand, useQuery, legacyEntityId } from '@/services';
import { Button, Skeleton } from '@/design-system/primitives';
import { Retry } from '../common/Retry';
export function MemoryHistory({ id, close }: { id: string; close: () => void }) {
  const { t } = useTranslation('agents');
  const dates = useDates();
  const { data, status, refetch } = useQuery('memory.get', { id });
  if (!data) return status === 'loading' ? <Skeleton lines={2} /> : <Retry retry={refetch} />;
  const conversation = data.provenance.conversationId;
  return (
    <section className="mt-3 flex flex-col gap-2 text-sm">
      {conversation && (
        <Link className="underline" to={'/chat/' + legacyEntityId(conversation)}>
          {t('recall.origin')}
        </Link>
      )}
      {data.tainted && !data.reviewedAt && (
        <Button
          size="sm"
          onClick={() =>
            void runCommand('memory.update', { id, patch: { reviewed: true } }).catch(
              () => undefined,
            )
          }
        >
          {t('recall.review')}
        </Button>
      )}
      <details>
        <summary>{t('transfer.history')}</summary>
        {data.revisions.map((row) => (
          <div className="flex flex-col gap-1 py-2" key={row.rev}>
            <strong>{row.title}</strong>
            <p>
              {row.changedBy} · {dates.dateTime(row.at)}
            </p>
            <p className="whitespace-pre-wrap">{row.content}</p>
            <Button
              size="sm"
              onClick={() =>
                void runCommand('memory.restoreRevision', { id, rev: row.rev })
                  .then(close)
                  .catch(() => undefined)
              }
            >
              {t('transfer.restore')}
            </Button>
          </div>
        ))}
      </details>
    </section>
  );
}
