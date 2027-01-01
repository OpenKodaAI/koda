import { useTranslation } from 'react-i18next';
import { MascotLoader } from '@/design-system/mascots';
import { Skeleton } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { useChatColumn } from '../lib/use-chat-column';

/** Loading layout matching the header, a few messages and the composer, with Koda fetching. */
export function ChatSkeleton() {
  const { t } = useTranslation('chat');
  const column = useChatColumn();
  return (
    <div className="flex h-full flex-col" aria-busy>
      <div className="flex h-12 shrink-0 items-center gap-3 border-b border-line px-6">
        <Skeleton className="size-8 rounded-full" />
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-4 w-16" />
      </div>
      <div
        className={cn('mx-auto flex w-full flex-1 flex-col justify-end gap-8 px-6 pb-6', column)}
      >
        <MascotLoader variant="inline" label={t('transcript.loading')} className="self-center" />
        <div className="flex gap-2">
          <Skeleton className="size-12 shrink-0 rounded-full" />
          <div className="flex flex-1 flex-col gap-2 pt-1">
            <Skeleton className="h-3 w-24" />
            <Skeleton lines={3} />
          </div>
        </div>
        <Skeleton className="ml-auto h-10 w-2/5 rounded-bubble" />
        <div className="flex gap-2">
          <Skeleton className="size-12 shrink-0 rounded-full" />
          <div className="flex flex-1 flex-col gap-2 pt-1">
            <Skeleton className="h-3 w-20" />
            <Skeleton lines={2} />
            <Skeleton className="mt-1 h-24 w-full rounded-xl" />
          </div>
        </div>
        <Skeleton className="h-24 w-full rounded-2xl" />
      </div>
    </div>
  );
}
