import { Skeleton } from '@/design-system/primitives';

/** List + detail placeholders while providers load. */
export function ProvidersSkeleton() {
  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex w-65 shrink-0 flex-col gap-2 border-r border-line p-4">
        {Array.from({ length: 7 }, (_, index) => (
          <div key={index} className="flex items-center gap-2.5 py-1.5">
            <Skeleton className="size-6 rounded-sm" />
            <Skeleton className="h-3.5 flex-1" />
          </div>
        ))}
      </div>
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 p-6">
        <div className="flex items-center gap-3">
          <Skeleton className="size-11 rounded-lg" />
          <Skeleton className="h-5 w-48" />
        </div>
        <Skeleton className="h-44 w-full rounded-lg" />
        <Skeleton className="h-28 w-full rounded-lg" />
        <Skeleton className="h-40 w-full rounded-lg" />
      </div>
    </div>
  );
}
