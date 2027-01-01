import {
  CircleAlert,
  CircleCheck,
  GitBranch,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  MessageCircleQuestion,
  MessageSquareWarning,
  Play,
  ShieldX,
  ThumbsUp,
  UserCheck,
  type LucideIcon,
} from 'lucide-react';
import type { WorkflowTrigger } from '@/domain';

const icons: Record<WorkflowTrigger, LucideIcon> = {
  'agent-started': Play,
  'agent-question': MessageCircleQuestion,
  'agent-finished': CircleCheck,
  'agent-failed': CircleAlert,
  'branch-created': GitBranch,
  'pr-draft': GitPullRequestDraft,
  'pr-opened': GitPullRequest,
  'review-requested': UserCheck,
  'changes-requested': MessageSquareWarning,
  'pr-approved': ThumbsUp,
  'checks-failed': ShieldX,
  'pr-merged': GitMerge,
  'pr-closed': GitPullRequestClosed,
};

/** What happened to the work, as a quiet mark in front of its rule. */
export function TriggerGlyph({ trigger }: { trigger: WorkflowTrigger }) {
  const Icon = icons[trigger];
  return <Icon aria-hidden strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" />;
}
