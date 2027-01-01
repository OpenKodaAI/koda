import { Skeleton } from '@/design-system/primitives';

/** Matches the Statuses layout: a heading and a card of rows per section. */
export function WorkflowSkeleton() {
  return (
    <div className="flex flex-col gap-7" aria-hidden>
      {[1, 3, 2].map((rows, section) => (
        <div key={section} className="flex flex-col gap-2">
          <div className="flex flex-col gap-1.5 px-1">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-3 w-64" />
          </div>
          <div className="flex flex-col rounded-lg border border-line bg-surface p-1">
            {Array.from({ length: rows }, (_, row) => (
              <div key={row} className="flex h-11 items-center gap-2.5 px-3">
                <Skeleton className="size-3.5 rounded-full" />
                <Skeleton className="h-3 w-32" />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
