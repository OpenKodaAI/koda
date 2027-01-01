import { Skeleton } from '@/design-system/primitives';

export function AgentCardSkeleton() {
  return (
    <div className="flex flex-col items-center gap-3 px-4 pt-5 pb-5" aria-hidden>
      <Skeleton className="size-32 rounded-full" />
      <Skeleton className="h-4 w-24" />
      <Skeleton className="h-3 w-32" />
    </div>
  );
}
