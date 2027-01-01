import { useTranslation } from 'react-i18next';
import type { FileChange } from '@/domain';
import { Tooltip } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';

type Status = FileChange['status'];

const letters: Record<Status, string> = {
  modified: 'M',
  added: 'A',
  deleted: 'D',
  renamed: 'R',
  untracked: 'U',
  conflicted: 'C',
};

const tones: Record<Status, string> = {
  modified: 'text-warning',
  added: 'text-success',
  untracked: 'text-success',
  deleted: 'text-danger',
  conflicted: 'text-danger',
  renamed: 'text-info',
};

export interface FileStatusLetterProps {
  status: Status;
  className?: string;
}

/** Git status as one colored letter (M A D R U C), with the full word in a tooltip. */
export function FileStatusLetter({ status, className }: FileStatusLetterProps) {
  const { t } = useTranslation('code');
  return (
    <Tooltip content={t(`fileStatus.${status}`)}>
      <span
        className={cn(
          'w-3 shrink-0 text-center font-mono text-xs font-medium',
          tones[status],
          className,
        )}
        aria-label={t(`fileStatus.${status}`)}
      >
        {letters[status]}
      </span>
    </Tooltip>
  );
}
