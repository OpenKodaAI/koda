import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { runCommand, useDataLayer } from '@/services';
import { Retry } from './Retry';
import { usePage } from './use-page';

/**
 * The files of an item that an agent wrote after it had read content from outside (L13 §7, L09
 * §5.15). A person who has checked a file clears its mark, and the item is read again without it.
 */
export function KnowledgeMarks({ id, count }: { id: string; count: number }) {
  const { t } = useTranslation('agents');
  const desktop = useDataLayer().target === 'desktop';
  const docs = usePage('knowledge.docs', { id, tainted: true, limit: 100 });
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<'cleared' | 'failed'>();

  async function clear(path: string) {
    setBusy(true);
    setResult(undefined);
    try {
      await runCommand('guardrails.clearFileTaint', { path });
      await runCommand('knowledge.syncNow', { id });
      setResult('cleared');
    } catch {
      setResult('failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex flex-col gap-2 rounded-md border border-line bg-surface p-3">
      <p className="font-medium">{t('indexing.marked.title', { count })}</p>
      <p className="text-fg-secondary">{t('indexing.marked.hint')}</p>
      {!desktop && <p className="text-fg-secondary">{t('indexing.marked.desktop')}</p>}
      {docs.failed && <Retry retry={docs.refetch} />}
      <ul className="flex flex-col gap-1">
        {docs.items.map(({ externalId, markedPath }) => (
          <li key={externalId} className="flex items-center justify-between gap-2">
            <span className="min-w-0 break-words">{externalId}</span>
            {markedPath !== undefined && (
              <Button
                size="sm"
                disabled={busy}
                aria-label={t('indexing.marked.clearOf', { name: externalId })}
                onClick={() => void clear(markedPath)}
              >
                {t('indexing.marked.clear')}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {docs.hasMore && (
        <Button size="sm" onClick={docs.fetchNext}>
          {t('recall.more')}
        </Button>
      )}
      <p role="status" className="text-fg-secondary">
        {result === 'cleared' && t('indexing.marked.cleared')}
      </p>
      {result === 'failed' && (
        <p role="alert" className="text-danger">
          {t('indexing.marked.failed')}
        </p>
      )}
    </section>
  );
}
