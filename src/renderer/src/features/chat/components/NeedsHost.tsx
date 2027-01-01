import { cloneElement, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Tooltip } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { useChat } from './chat-context';

interface NeedsHostProps {
  /** A control that rests with `disabled`. */
  children: ReactElement<{ disabled?: boolean }>;
  className?: string;
}

/** What only the host of the conversation can do rests while it is away, and says why (L24b §5.24). */
export function NeedsHost({ children, className }: NeedsHostProps) {
  const { t } = useTranslation('chat');
  const { hostLink } = useChat();
  if (hostLink?.phase !== 'away') return children;
  return (
    <Tooltip content={t('host.needed', { host: hostLink.name })}>
      <span className={cn('inline-flex', className)}>
        {cloneElement(children, { disabled: true })}
      </span>
    </Tooltip>
  );
}
