import { CircleSlash } from 'lucide-react';
import { Skeleton } from '@/design-system/primitives';
import { BlockCard } from '../BlockCard';

/** Placeholder with the shape of an entity card while it loads. */
export function EntitySkeleton({ label }: { label: string }) {
  return (
    <BlockCard narrow className="flex items-start gap-3 p-3" aria-busy aria-label={label}>
      <Skeleton className="size-4 rounded-full" />
      <div className="flex flex-1 flex-col gap-2">
        <Skeleton className="h-3.5 w-3/5" />
        <Skeleton className="h-3 w-2/5" />
      </div>
    </BlockCard>
  );
}

/** Quiet card when the referenced task, PR, pipeline… cannot be found. */
export function EntityUnavailable({ text }: { text: string }) {
  return (
    <BlockCard narrow className="flex items-center gap-2 border-dashed bg-transparent px-3 py-2.5">
      <CircleSlash strokeWidth={1.75} className="size-3.5 shrink-0 text-fg-faint" aria-hidden />
      <p className="truncate text-xs text-fg-muted">{text}</p>
    </BlockCard>
  );
}
