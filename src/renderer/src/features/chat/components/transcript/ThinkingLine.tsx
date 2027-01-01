import { useTranslation } from 'react-i18next';
import { Shimmer } from '@/design-system/motion';

/** "Thinking…", in the place where the next words or steps of the agent appear. */
export function ThinkingLine({ name }: { name: string }) {
  const { t } = useTranslation('chat');
  return (
    <div>
      <span aria-hidden>
        <Shimmer className="text-base">{t('transcript.thinking')}</Shimmer>
      </span>
      <span className="sr-only" role="status">
        {t('transcript.isThinking', { name })}
      </span>
    </div>
  );
}
