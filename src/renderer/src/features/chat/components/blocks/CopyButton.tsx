import { Check, Copy } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cn } from '@/shared/lib/cn';
import { useBlocksT } from './use-blocks-t';

export interface CopyButtonProps {
  text: string;
  className?: string;
}

/** "Copy" that turns into a green "Copied" for 1.5s. */
export function CopyButton({ text, className }: CopyButtonProps) {
  const { t } = useBlocksT();
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = () => {
    void navigator.clipboard?.writeText(text).catch(() => undefined);
    setCopied(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <button
      type="button"
      onClick={copy}
      aria-live="polite"
      className={cn(
        'inline-flex h-control-sm items-center gap-1 rounded-sm px-1.5 text-xs font-medium transition-colors duration-(--duration-fast) ease-out active:scale-[0.97]',
        copied ? 'text-success' : 'text-fg-muted hover:bg-hover hover:text-fg',
        className,
      )}
    >
      {copied ? (
        <Check strokeWidth={2} className="size-3.5" aria-hidden />
      ) : (
        <Copy strokeWidth={1.75} className="size-3.5" aria-hidden />
      )}
      {copied ? t('code.copied') : t('code.copy')}
    </button>
  );
}
