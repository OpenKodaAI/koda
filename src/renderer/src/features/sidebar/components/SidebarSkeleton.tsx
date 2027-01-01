import { Skeleton } from '@/design-system/primitives';

/** Eight placeholder rows shaped like conversation rows. */
export function SidebarSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-1 px-2 pt-3">
      <Skeleton className="mx-2 mb-2 h-2.5 w-16" />
      {Array.from({ length: 8 }, (_, index) => (
        <div key={index} className="flex h-12 items-center gap-2.5 px-1.5">
          <Skeleton className="size-9 shrink-0 rounded-full" />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <Skeleton className="h-2.5" style={{ width: `${40 + ((index * 17) % 35)}%` }} />
            <Skeleton className="h-2 w-4/5" />
          </div>
        </div>
      ))}
    </div>
  );
}
