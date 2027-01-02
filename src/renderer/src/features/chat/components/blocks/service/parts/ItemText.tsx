import { useState } from 'react';
import { cn } from '@/shared/lib/cn';
import { useBlocksT } from '../../use-blocks-t';

const LONG = 480;
const LINES = 8;

export interface ItemTextProps {
  text: string;
  detail: boolean;
  /** Code, a query or the place of an error. */
  mono?: boolean;
  /** Lines of it in a list. */
  lines?: 1 | 2;
}

/** The text of an item: a line of it in a list, all of it with a click where the item is alone. */
export function ItemText({ text, detail, mono = false, lines = 1 }: ItemTextProps) {
  const { t } = useBlocksT();
  const [all, setAll] = useState(false);
  const face = mono ? 'font-mono text-xs leading-5' : 'text-sm';
  if (!detail) {
    return (
      <p className={cn('text-fg-muted', face, lines === 2 ? 'line-clamp-2' : 'truncate')}>{text}</p>
    );
  }
  const long = text.length > LONG || text.split('\n').length > LINES;
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <p
        className={cn(
          'max-w-full break-words whitespace-pre-wrap text-fg-secondary',
          face,
          long && !all && 'line-clamp-6',
        )}
      >
        {text}
      </p>
      {long ? (
        <button
          type="button"
          aria-expanded={all}
          onClick={() => setAll((value) => !value)}
          className="touch-target relative rounded-xs text-xs font-medium text-fg-muted hover:text-fg"
        >
          {all ? t('service.lessText') : t('service.allText')}
        </button>
      ) : null}
    </div>
  );
}
