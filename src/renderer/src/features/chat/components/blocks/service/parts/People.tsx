import { Avatar } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { useBlocksT } from '../../use-blocks-t';

const SHOWN = { row: 3, detail: 6 } as const;

/** Several people: overlapping faces in a row, faces with names where there is room. */
export function People({ names, detail }: { names: string[]; detail: boolean }) {
  const { t } = useBlocksT();
  const shown = names.slice(0, detail ? SHOWN.detail : SHOWN.row);
  const hidden = names.length - shown.length;
  const more = hidden > 0 ? t('service.morePeople', { count: hidden }) : undefined;
  if (!detail) {
    return (
      <span className="inline-flex items-center gap-1" title={names.join(', ')}>
        <span className="sr-only">{names.join(', ')}</span>
        <span aria-hidden className="flex">
          {shown.map((name, index) => (
            <Avatar
              key={index}
              name={name}
              size="sm"
              className={cn('bg-raised', index > 0 && '-ml-1')}
            />
          ))}
        </span>
        {more ? <span aria-hidden>{more}</span> : null}
      </span>
    );
  }
  return (
    <ul className="flex flex-wrap items-center gap-x-3 gap-y-1.5 pt-1 text-xs text-fg-secondary">
      {shown.map((name, index) => (
        <li key={index} className="flex max-w-full min-w-0 items-center gap-1.5">
          <Avatar name={name} size="sm" aria-hidden />
          <span className="truncate">{name}</span>
        </li>
      ))}
      {more ? <li className="text-fg-muted">{more}</li> : null}
    </ul>
  );
}
