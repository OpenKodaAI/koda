import { AppWindow, Eye, EyeOff, Monitor } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  FrameThumb,
  isStarting,
  LiveView,
  StopButton,
  useAgentName,
  useLeaveScreen,
  useLiveSession,
} from '@/features/computer';
import { Badge, Button, type BadgeTone } from '@/design-system/primitives';
import { useHostName } from '@/features/hosts';
import { useCommand } from '@/services';
import { BlockCard, BlockCardHeader } from '../BlockCard';
import type { BlockOf } from '../types';
import { TakeoverPart } from './TakeoverPart';

export type ComputerBlockData = BlockOf<'computer'>;

const TONE: Record<ComputerBlockData['state'], BadgeTone> = {
  starting: 'neutral',
  active: 'info',
  awaiting_approval: 'warning',
  taken_over: 'warning',
  paused: 'warning',
  ended: 'neutral',
};

/**
 * A session of the browser or of the screen in the conversation (L23 §9): watch it, stop it, let it
 * go on, or act in the page and say that it is done. The live row of the Core is newer than the
 * block, so it wins while the session lives. A host sends no moving picture of an agent that works
 * there, so its card has the last picture and nothing to watch (L23 §5.11).
 */
export function ComputerBlock({ block }: { block: ComputerBlockData }) {
  const { t } = useTranslation('computer');
  const root = useRef<HTMLDivElement>(null);
  const live = useLiveSession(block.computerSessionId);
  const agent = useAgentName(block.agentId);
  const resume = useCommand('computer.resume');
  const { state, pausedBy, takeover, endReason } = live ?? block;
  const ended = state === 'ended';
  const hostId = live?.hostId;
  const host = useHostName()(hostId);
  const title = hostId
    ? t(`card.onHost.${block.kind}`, { agent, host })
    : t(`card.${block.kind}`, { agent });
  const [open, setOpen] = useState(false);
  const canWatch =
    live !== undefined && !hostId && !ended && state !== 'taken_over' && !isStarting(live);
  const watching = open && canWatch;
  useLeaveScreen(root, open, () => setOpen(false));

  return (
    <BlockCard ref={root} role="group" aria-label={title}>
      <BlockCardHeader
        icon={block.kind === 'browser' ? <AppWindow /> : <Monitor />}
        title={title}
        meta={
          <Badge tone={TONE[state]} dot>
            {t(`state.${state}`)}
          </Badge>
        }
      />
      <div className="flex flex-col items-start gap-3 px-4 pt-2 pb-4">
        {state === 'paused' && pausedBy ? (
          <p className="text-sm text-fg-secondary">{t(`paused.${pausedBy}`)}</p>
        ) : null}
        {endReason ? <p className="text-sm text-fg-secondary">{t(`ended.${endReason}`)}</p> : null}
        {state === 'taken_over' && takeover ? (
          <TakeoverPart
            key={takeover.requestedAt}
            sessionId={block.computerSessionId}
            takeover={takeover}
            agent={agent}
            hostId={hostId}
            open={open}
            onOpen={setOpen}
          >
            <StopButton sessionId={block.computerSessionId} />
          </TakeoverPart>
        ) : null}
        {ended || (state === 'taken_over' && takeover) ? null : (
          <div className="flex flex-wrap items-center gap-1.5">
            {canWatch ? (
              <Button
                size="sm"
                icon={open ? <EyeOff strokeWidth={1.75} /> : <Eye strokeWidth={1.75} />}
                aria-expanded={open}
                onClick={() => setOpen(!open)}
              >
                {t(open ? 'live.close' : 'live.open')}
              </Button>
            ) : null}
            {state === 'paused' ? (
              <Button
                size="sm"
                variant="primary"
                loading={resume.state === 'pending'}
                onClick={() =>
                  void resume.run({ computerSessionId: block.computerSessionId as `cus_${string}` })
                }
              >
                {t('card.resume')}
              </Button>
            ) : null}
            <StopButton sessionId={block.computerSessionId} />
          </div>
        )}
        {watching ? (
          <div className="w-full">
            <LiveView session={live} agent={agent} />
          </div>
        ) : null}
        {!watching && state !== 'taken_over' && block.lastFrame ? (
          <FrameThumb blobId={block.lastFrame} />
        ) : null}
      </div>
    </BlockCard>
  );
}
