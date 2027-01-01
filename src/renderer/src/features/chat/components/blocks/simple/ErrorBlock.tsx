import { CircleAlert, RotateCw } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Button } from '@/design-system/primitives';
import { translateMessage } from '@/shared/i18n/translate-message';
import { BlockCard } from '../BlockCard';
import type { BlockOf } from '../types';
import { useBlocksT } from '../use-blocks-t';

export interface ErrorBlockProps {
  block: BlockOf<'error'>;
  /** Runs the answer again. Absent where that is not possible, and then there is no button. */
  onRetry?: () => Promise<boolean>;
  /** "Compact now" and "Clear", for a conversation that is too long for its model (L07 §6). */
  freeContext?: ReactNode;
}

/**
 * Red-tinted card with the error, in the reader's language (L06 §5.11): only blocks of before carry
 * a text of their own. Its Retry asks for the whole answer again; that
 * replaces it.
 */
export function ErrorBlock({ block, onRetry, freeContext }: ErrorBlockProps) {
  const { t, i18n } = useBlocksT();
  // `context.prefix_too_large` gives the ids of its three largest categories (L07 §6).
  const parts = String(block.message?.params?.['categories'] ?? '')
    .split(',')
    .filter((id) => i18n.exists(`context.categories.${id}`, { ns: 'chat' }))
    .map((id) => t(`chat:context.categories.${id}`));
  const [asking, setAsking] = useState(false);
  const retry = () => {
    if (!onRetry) return;
    setAsking(true);
    void onRetry().finally(() => setAsking(false));
  };

  return (
    <BlockCard
      tone="danger"
      narrow
      className="flex items-start gap-3 p-3 max-md:flex-wrap"
      role="alert"
    >
      <CircleAlert strokeWidth={1.75} className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="text-sm font-medium text-fg">
          {block.message ? translateMessage(block.message) : block.title}
        </p>
        {parts.length > 0 ? (
          <p className="text-xs leading-relaxed text-fg-secondary">
            {t('largestParts', { list: new Intl.ListFormat(i18n.language).format(parts) })}
          </p>
        ) : null}
        {block.detail ? (
          <p className="text-xs leading-relaxed text-fg-secondary">{block.detail}</p>
        ) : null}
        {block.code === 'context.window_exceeded' ? freeContext : null}
      </div>
      {block.retryable && onRetry ? (
        <Button
          size="sm"
          variant="secondary"
          className="shrink-0 bg-surface max-md:w-full"
          loading={asking}
          icon={<RotateCw strokeWidth={1.75} />}
          onClick={retry}
        >
          {t('common:actions.retry')}
        </Button>
      ) : null}
    </BlockCard>
  );
}
