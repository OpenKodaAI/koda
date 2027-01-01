import { AppWindow, FileDiff, ListChecks, Monitor } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ModelIcon } from '@/design-system/brands';
import { Collapse, Shimmer } from '@/design-system/motion';
import { useAgentName } from '@/features/computer';
import { QuietLine } from './QuietLine';
import type { BlockOf } from './types';
import { useActivityDetail, useFold } from './use-activity';
import { useBlocksT } from './use-blocks-t';
import { WorkerState } from './work/WorkerState';

/** What an agent did, apart from its words. */
type Activity = BlockOf<'plan' | 'worker' | 'diff' | 'computer'>;

const strokeWidth = 1.75;
const Name = ({ children }: { children: ReactNode }) => (
  <span className="min-w-0 truncate font-medium text-fg-secondary">{children}</span>
);

function PlanLine({ block }: { block: BlockOf<'plan'> }) {
  const { t } = useBlocksT();
  const done = block.steps.filter((step) => step.status === 'done').length;
  const active = block.steps.find((step) => step.status === 'active');
  return (
    <>
      <ListChecks strokeWidth={strokeWidth} aria-hidden />
      <Name>{active ? <Shimmer>{active.label}</Shimmer> : block.title}</Name>
      <span className="shrink-0 tabular">
        {t('plan.progress', { done, total: block.steps.length })}
      </span>
    </>
  );
}

function WorkerLine({ block }: { block: BlockOf<'worker'> }) {
  return (
    <>
      {block.model ? <ModelIcon model={block.model} size={14} label={null} color /> : null}
      <Name>{block.name}</Name>
      <span className="flex shrink-0 items-center gap-1">
        <WorkerState event={block.event} />
      </span>
    </>
  );
}

function DiffLine({ block: { file } }: { block: BlockOf<'diff'> }) {
  return (
    <>
      <FileDiff strokeWidth={strokeWidth} aria-hidden />
      <span className="min-w-0 truncate font-mono">{file.path}</span>
      <span className="flex shrink-0 gap-1.5 font-mono tabular">
        <span className="text-success">+{file.added}</span>
        <span className="text-danger">−{file.removed}</span>
      </span>
    </>
  );
}

function ComputerLine({ block }: { block: BlockOf<'computer'> }) {
  const { t } = useTranslation('computer');
  const agent = useAgentName(block.agentId);
  const Icon = block.kind === 'browser' ? AppWindow : Monitor;
  return (
    <>
      <Icon strokeWidth={strokeWidth} aria-hidden />
      <Name>{t(`card.${block.kind}`, { agent })}</Name>
      <span className="shrink-0">{t(`state.${block.state}`)}</span>
    </>
  );
}

function Line({ block }: { block: Activity }) {
  switch (block.type) {
    case 'plan':
      return <PlanLine block={block} />;
    case 'worker':
      return <WorkerLine block={block} />;
    case 'diff':
      return <DiffLine block={block} />;
    case 'computer':
      return <ComputerLine block={block} />;
  }
}

/**
 * The card of something an agent did. With compact activity it is one line, and a press opens the
 * card. A session of the screen stays a card while it lives, because its Stop must be in reach.
 */
export function ActivityFold({ block, children }: { block: Activity; children: ReactNode }) {
  const compact = useActivityDetail() === 'compact';
  const [open, toggle] = useFold(false);
  if (!compact || (block.type === 'computer' && block.state !== 'ended')) return children;
  return (
    <div className="flex min-w-0 flex-col">
      <QuietLine open={open} onToggle={toggle}>
        <Line block={block} />
      </QuietLine>
      <Collapse open={open}>
        <div className="pt-1.5">{children}</div>
      </Collapse>
    </div>
  );
}
