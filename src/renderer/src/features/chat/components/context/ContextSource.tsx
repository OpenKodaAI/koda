import { useTranslation } from 'react-i18next';
import type { OutputOf } from '@/services';
import { UnknownRing } from './UnknownRing';

/** Who counts the context. A share that nobody reports is a dashed ring, never a number. */
export function ContextSource({
  usage,
  summary,
}: {
  usage: OutputOf<'context.usage'>;
  summary: boolean;
}) {
  const { t } = useTranslation('chat');
  const { source, managedBy } = usage;
  const unknown = source === 'unknown';
  const manager = managedBy
    ? t('context.managed', {
        runtime: t('providers:runtime.name.' + managedBy, { defaultValue: managedBy }),
      })
    : null;
  if (unknown)
    return (
      <span className="flex items-start gap-1.5" title={t('context.unavailable')}>
        <UnknownRing size={14} className="mt-px" />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className={manager && summary ? 'sr-only' : undefined}>
            {t('context.unavailable')}
          </span>
          {manager ? <span>{manager}</span> : null}
        </span>
      </span>
    );
  return (
    <>
      {/* In the side panel only a number that is a guess needs a word. */}
      {summary && source !== 'estimate' ? null : <span>{t(`context.sources.${source}`)}</span>}
      {manager ? <span>{manager}</span> : null}
    </>
  );
}
