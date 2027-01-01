import { Clock3, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import type { Message } from '@/domain';
import { useHostName } from '@/features/hosts';
import { translateMessage } from '@/shared/i18n/translate-message';
import { deleteMessage, retryRefused } from '../model';

/**
 * Under a message that its host does not have (L24b §5.25): it waits for the host, or the host did
 * not take it and says why. One that is only on its way shows that in the place of its time.
 */
export function PendingLine({ message }: { message: Message }) {
  const { t } = useTranslation('chat');
  const nameOf = useHostName();
  const { pending } = message;
  if (!pending || pending.state === 'sending') return null;
  const failed = pending.state === 'failed';
  const host = nameOf(pending.hostId);
  const Icon = failed ? TriangleAlert : Clock3;

  return (
    <div className="mt-1 flex max-w-[80%] items-center gap-1.5 text-xs text-fg-muted">
      <Icon
        aria-hidden
        strokeWidth={1.75}
        className={failed ? 'size-3.5 shrink-0 text-danger' : 'size-3.5 shrink-0'}
      />
      <p className="min-w-0">
        {t(failed ? 'host.refused' : 'host.waiting', { host })}
        {failed && pending.code ? ` ${translateMessage({ key: pending.code })}` : ''}
      </p>
      {failed ? (
        <Button size="xs" variant="ghost" onClick={() => void retryRefused(pending.runId)}>
          {t('common:actions.retry')}
        </Button>
      ) : null}
      <Button size="xs" variant="ghost" onClick={() => void deleteMessage(message.id)}>
        {t('common:actions.remove')}
      </Button>
    </div>
  );
}
