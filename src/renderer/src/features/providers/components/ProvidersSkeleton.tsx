import { PageBody, Skeleton } from '@/design-system/primitives';

/** Rows in the place of the providers while they load. */
export function ProvidersSkeleton() {
  return (
    <PageBody maxWidth="md" className="flex flex-col gap-5 px-8 pt-16">
      {Array.from({ length: 5 }, (_, index) => (
        <div key={index} className="flex items-center gap-4">
          <Skeleton className="size-9 rounded-full" />
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton className="h-3.5 w-32" />
            <Skeleton className="h-3 w-48" />
          </div>
        </div>
      ))}
    </PageBody>
  );
}
