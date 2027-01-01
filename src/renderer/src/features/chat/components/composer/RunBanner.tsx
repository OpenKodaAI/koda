import { CirclePause, Clock3, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import { Button } from '@/design-system/primitives';
import { useQuery } from '@/services';
import { cn } from '@/shared/lib/cn';
import {
  continueQueue,
  continueWithout,
  resumeRun,
  retryApproval,
  stopRun,
  useChatStore,
} from '../model';
import { useChat } from '../chat-context';
import { NeedsHost } from '../NeedsHost';

/** Holds that release by themselves or need no action from the person: the banner only informs. */
const AUTO_HOLDS: ReadonlySet<string> = new Set([
  'agent-busy',
  'task-limit',
  'channel-limit',
  'worktree-busy',
  'computer-busy',
  'agent-paused',
]);

/** Approval kinds that name a call to leave out (L09 §5.8 item 6); `limit` and `budget` do not. */
const CONTINUABLE: ReadonlySet<string> = new Set(['tool', 'instructions.write', 'egress']);

/**
 * The state of the run in front of the queue, when it is not a plain "running" (L06 §9): paused
 * (Resume), interrupted (Resume), held with its reason and time (Retry, Continue without it,
 * Stop), and a queue paused after a failed run (Continue). Waiting for a decision or an answer is
 * the pending card's.
 */
export function RunBanner() {
  const { t } = useTranslation('chat');
  const dates = useDates();
  const { conversation, hostLink } = useChat();
  const id = conversation.id;
  const run = useChatStore((state) => state.chats[id]?.run);
  const queuePaused = useChatStore((state) => state.chats[id]?.queuePaused ?? false);
  const sessionId = useChatStore((state) => state.chats[id]?.transcript.cursor?.sessionId);
  const expired = run?.state === 'held' && run.holdReason === 'approval-expired';
  const approvals = useQuery(
    'approvals.list',
    { state: 'expired', ...(sessionId ? { sessionId } : {}) },
    { enabled: expired },
  );
  const approval = expired
    ? approvals.data?.items.find((row) => row.runId === run.id && row.blocking)
    : undefined;

  if (run?.state === 'paused' && hostLink?.killSwitchOn) {
    return (
      <Banner
        wrap
        icon={<CirclePause strokeWidth={1.75} className="size-3.5" />}
        text={t('run.pausedByHost', { host: hostLink.name })}
        actions={
          <Button size="sm" variant="ghost" onClick={() => void stopRun(id)}>
            {t('common:actions.stop')}
          </Button>
        }
      />
    );
  }

  if (run?.state === 'paused' || run?.state === 'interrupted') {
    return (
      <Banner
        icon={<CirclePause strokeWidth={1.75} className="size-3.5" />}
        text={t(run.state === 'paused' ? 'run.paused' : 'run.interrupted')}
        actions={
          <>
            <NeedsHost>
              <Button size="sm" variant="secondary" onClick={() => void resumeRun(run.id)}>
                {t('run.resume')}
              </Button>
            </NeedsHost>
            <Button size="sm" variant="ghost" onClick={() => void stopRun(id)}>
              {t('common:actions.stop')}
            </Button>
          </>
        }
      />
    );
  }

  // The message itself says that it waits for the host (L24b §5.25).
  if (run?.state === 'held' && !(run.holdReason === 'offline' && hostLink)) {
    const reason = run.holdReason ?? 'other';
    const until = run.holdUntil
      ? ` · ${t('run.heldUntil', { time: dates.time(run.holdUntil) })}`
      : '';
    return (
      <Banner
        icon={<Clock3 strokeWidth={1.75} className="size-3.5" />}
        text={`${t(`run.held.${reason}`, { defaultValue: t('run.held.other') })}${until}`}
        actions={
          <>
            {expired ? (
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!approval}
                  onClick={() => approval && void retryApproval(approval.id)}
                >
                  {t('common:actions.retry')}
                </Button>
                {approval && CONTINUABLE.has(approval.kind) ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void continueWithout(approval.id)}
                  >
                    {t('run.continueWithout')}
                  </Button>
                ) : null}
              </>
            ) : !AUTO_HOLDS.has(reason) ? (
              <NeedsHost>
                <Button size="sm" variant="secondary" onClick={() => void resumeRun(run.id)}>
                  {t('common:actions.retry')}
                </Button>
              </NeedsHost>
            ) : null}
            <Button size="sm" variant="ghost" onClick={() => void stopRun(id)}>
              {t('common:actions.stop')}
            </Button>
          </>
        }
      />
    );
  }

  if (queuePaused) {
    return (
      <Banner
        icon={<TriangleAlert strokeWidth={1.75} className="size-3.5" />}
        text={t('run.queuePaused')}
        actions={
          <NeedsHost>
            <Button size="sm" variant="secondary" onClick={() => void continueQueue(id)}>
              {t('run.continueQueue')}
            </Button>
          </NeedsHost>
        }
      />
    );
  }
  return null;
}

interface BannerProps {
  icon: React.ReactNode;
  text: string;
  actions: React.ReactNode;
  /** The text says what to do, so all of it shows. */
  wrap?: boolean;
}

function Banner({ icon, text, actions, wrap }: BannerProps) {
  return (
    <div
      role="status"
      className={cn(
        'flex min-h-10 items-center gap-2 rounded-lg bg-raised py-1 pr-1.5 pl-3 text-sm shadow-float',
      )}
    >
      <span aria-hidden className="shrink-0 text-warning">
        {icon}
      </span>
      <span className={cn('min-w-0 flex-1 text-fg-secondary', !wrap && 'truncate')}>{text}</span>
      {actions}
    </div>
  );
}
