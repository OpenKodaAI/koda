import { SessionWarning } from '@/features/providers';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { translateMessage } from '@/shared/i18n/translate-message';
import { dropHeldAnswer, forgetSentAnswer, useAnswerEntry } from '@/shared/lib/deferred-answers';
import { closedRequest, type PendingBlock } from '../model';
import { ActivityFold } from './ActivityFold';
import { McpAppBlock } from './mcp/McpAppBlock';
import type { MessageBlock } from '@/domain';
import { CodeBlock } from './code/CodeBlock';
import { CardsBlock } from './data/CardsBlock';
import { ChartBlock } from './data/ChartBlock';
import { ListBlock } from './data/ListBlock';
import { StatsBlock } from './data/StatsBlock';
import { ComputerBlock } from './computer/ComputerBlock';
import { DecisionBlock } from './decision/DecisionBlock';
import { DiffBlock } from './diff/DiffBlock';
import { AgentsCard } from './entities/AgentsCard';
import { ArtifactCard } from './entities/ArtifactCard';
import { ChannelCard } from './entities/ChannelCard';
import { CiCard } from './entities/CiCard';
import { IssueCard } from './entities/IssueCard';
import { PullRequestCard } from './entities/PullRequestCard';
import { TaskCard } from './entities/TaskCard';
import { FormBlock } from './form/FormBlock';
import { LinkBlock } from './links/LinkBlock';
import { LinksBlock } from './links/LinksBlock';
import { AudioBlock } from './media/AudioBlock';
import { ImagesBlock } from './media/ImagesBlock';
import { ServiceBlock } from './service/ServiceBlock';
import { ErrorBlock } from './simple/ErrorBlock';
import { FileBlock } from './simple/FileBlock';
import { MemoryBlock } from './simple/MemoryBlock';
import { PlanBlock } from './simple/PlanBlock';
import { SourcesBlock } from './simple/SourcesBlock';
import { TableBlock } from './simple/TableBlock';
import { TextBlock } from './text/TextBlock';
import type { BlockContext } from './types';
import { WorkBlock } from './work/WorkBlock';
import { WorkerBlock } from './work/WorkerBlock';

export interface BlockRendererProps {
  block: MessageBlock;
  context: BlockContext;
  /** The place of the block in its message: an action on the card of a service names it. */
  index?: number;
  /** Makes decision and form blocks controlled: called with the answered block. */
  onChange?: (next: MessageBlock) => void;
}

function ClosedRequest({ id, title, reason }: NonNullable<ReturnType<typeof closedRequest>>) {
  const { t } = useTranslation('chat');
  const phase = useAnswerEntry(id)?.phase;
  useEffect(() => {
    if (phase === 'held') dropHeldAnswer(id);
    else if (phase === 'sent') forgetSentAnswer(id);
  }, [id, phase]);
  return (
    <div className="flex min-h-8 items-center gap-2 text-sm" role="status">
      <span className="text-fg-muted">{t(`pending.resolution.${reason}`)}</span>
      <span className="text-fg-secondary">
        {id.startsWith('eli_') ? translateMessage({ key: title }) : title}
      </span>
    </div>
  );
}

function Warning({ context }: { context: BlockContext }) {
  if (!context.sessionId) return null;
  return <SessionWarning conversationId={context.conversationId} sessionId={context.sessionId} />;
}

function RequestBlock({ block, context, onChange }: BlockRendererProps & { block: PendingBlock }) {
  const closed = closedRequest(block);
  if (closed) return <ClosedRequest {...closed} />;
  const { answers } = context;
  if (block.type === 'decision') {
    return (
      <DecisionBlock
        warning={<Warning context={context} />}
        block={block}
        onChange={onChange}
        onAnswer={answers && ((option, clickAt) => answers.decide(block.id, option, clickAt))}
        expiresAt={answers?.expiresAt && (() => answers.expiresAt?.(block.id))}
      />
    );
  }
  return (
    <FormBlock
      block={block}
      onChange={onChange}
      onSubmit={answers && ((values) => answers.submit(block.id, values))}
      onCancel={answers?.cancelOf?.(block.id)}
      undoable={answers ? answers.undoable(block.id) : false}
      unavailable={answers ? !answers.canAnswer(block.id) : false}
      expiresAt={answers?.expiresAt && (() => answers.expiresAt?.(block.id))}
    />
  );
}

/** Renders any message block. The switch is exhaustive: a new block type fails to compile. */
export function BlockRenderer({ block, context, index, onChange }: BlockRendererProps) {
  switch (block.type) {
    case 'text':
      return <TextBlock block={block} />;
    case 'code':
      return <CodeBlock block={block} />;
    case 'diff':
      return (
        <ActivityFold block={block}>
          <DiffBlock block={block} context={context} />
        </ActivityFold>
      );
    case 'images':
      return <ImagesBlock block={block} />;
    case 'audio':
      return <AudioBlock block={block} />;
    case 'link':
      return (
        <LinkBlock
          key={[context.messageId, block.url].join(':')}
          block={block}
          messageId={context.messageId}
        />
      );
    case 'links':
      return <LinksBlock key={context.messageId} block={block} messageId={context.messageId} />;
    case 'cards':
      return <CardsBlock block={block} />;
    case 'list':
      return <ListBlock block={block} />;
    case 'stats':
      return <StatsBlock block={block} />;
    case 'file':
      return <FileBlock block={block} />;
    case 'table':
      return <TableBlock block={block} />;
    case 'chart':
      return <ChartBlock block={block} />;
    case 'decision':
    case 'form':
      return <RequestBlock block={block} context={context} onChange={onChange} />;
    case 'task':
      return <TaskCard taskId={block.taskId} />;
    case 'pull-request':
      return <PullRequestCard repoId={block.repoId} number={block.number} />;
    case 'ci':
      return <CiCard repoId={block.repoId} pipelineId={block.pipelineId} />;
    case 'issue':
      return <IssueCard repoId={block.repoId} number={block.number} />;
    case 'artifact':
      return <ArtifactCard artifactId={block.artifactId} agentId={block.agentId} />;
    case 'agents':
      return <AgentsCard agentIds={block.agentIds} />;
    case 'channel':
      return <ChannelCard conversationId={block.conversationId} />;
    case 'service':
      return <ServiceBlock block={block} context={context} index={index} />;
    case 'sources':
      return <SourcesBlock block={block} />;
    case 'memory':
      return <MemoryBlock block={block} messageId={context.messageId} />;
    case 'error':
      return <ErrorBlock block={block} onRetry={context.retry} freeContext={context.freeContext} />;
    case 'work':
      return <WorkBlock block={block} warning={<Warning context={context} />} />;
    case 'worker':
      return (
        <ActivityFold block={block}>
          <WorkerBlock block={block} context={context} />
        </ActivityFold>
      );
    case 'mcp-app':
      return <McpAppBlock block={block} />;
    case 'plan':
      return (
        <ActivityFold block={block}>
          <PlanBlock block={block} />
        </ActivityFold>
      );
    case 'computer':
      return (
        <ActivityFold block={block}>
          <ComputerBlock block={block} />
        </ActivityFold>
      );
    default:
      return assertNever(block);
  }
}

function assertNever(block: never): never {
  throw new Error(`Unknown message block: ${JSON.stringify(block)}`);
}
