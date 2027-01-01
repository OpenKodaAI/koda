import { useTranslation } from 'react-i18next';
import { Skeleton } from '@/design-system/primitives';

/** Same frame as the summary: header line, the team, then the two columns as quiet lines. */
export function HomeSkeleton() {
  const { t } = useTranslation('home');
  return (
    <div role="status" aria-label={t('loading')} className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Skeleton className="h-8 w-72" />
        <Skeleton className="h-4 w-44" />
      </div>
      <div className="flex gap-1 overflow-hidden">
        {[0, 1, 2, 3, 4, 5].map((index) => (
          <div key={index} className="flex min-w-25 flex-1 flex-col items-center gap-2 py-2">
            <Skeleton className="size-[52px] rounded-full" />
            <Skeleton className="h-3 w-14" />
          </div>
        ))}
      </div>
      <div className="grid gap-y-8 @3xl/home:grid-cols-2">
        <div className="flex flex-col gap-4 @3xl/home:pr-8">
          <Skeleton className="h-4 w-20" />
          <Skeleton lines={6} />
        </div>
        <div className="flex flex-col gap-4 @3xl/home:border-l @3xl/home:border-line @3xl/home:pl-8">
          <Skeleton className="h-4 w-20" />
          <Skeleton lines={6} />
        </div>
      </div>
    </div>
  );
}
