import { Skeleton } from '@/design-system/primitives';

export function AgentCardSkeleton() {
  return (
    <div className="flex gap-4 rounded-xl border border-line bg-surface p-4" aria-hidden>
      <Skeleton className="size-24 rounded-2xl" />
      <div className="flex flex-1 flex-col gap-2 pt-1">
        <Skeleton className="h-4 w-32" />
        <Skeleton lines={2} />
        <Skeleton className="mt-auto h-3 w-2/3" />
      </div>
    </div>
  );
}
