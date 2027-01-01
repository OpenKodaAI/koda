import type {
  MergeMethodSchema,
  PullStateSchema,
  IssueStateSchema,
} from '@koda/contracts/entities/forge';
import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import type { IntegrationGrantView } from '@koda/contracts/entities/integrations';
import type { GitToolContext, GitToolOwner, ProjectGitTools } from '../code';
import type { IntegrationAccessRows } from '../integrations';
import type * as z from 'zod';

type Body = { body: string };
type Numbered = { number: number };
type Run = { pipeline_id: string };
export type ForgeAction =
  | { kind: 'pr_list'; state: z.infer<typeof PullStateSchema> | 'all' }
  | ({ kind: 'pr_get' | 'pr_diff' | 'issue_get' | 'issue_close' } & Numbered)
  | ({ kind: 'pr_create'; title: string; base: string; head: string; draft: boolean } & Body)
  | ({ kind: 'pr_comment'; path?: string | undefined; line?: number | undefined } & Body & Numbered)
  | ({ kind: 'pr_review'; event: 'approve' | 'comment' | 'request-changes' } & Body & Numbered)
  | ({ kind: 'pr_reply'; thread_id: string } & Body)
  | ({ kind: 'pr_merge'; method: z.infer<typeof MergeMethodSchema> } & Numbered)
  | { kind: 'ci_list'; ref?: string | undefined }
  | ({ kind: 'ci_logs'; job_id?: string | undefined } & Run)
  | ({ kind: 'ci_rerun'; failed_only: boolean } & Run)
  | ({ kind: 'ci_cancel' } & Run)
  | {
      kind: 'ci_dispatch';
      workflow: string;
      ref: string;
      inputs: Record<string, string | number | boolean>;
    }
  | { kind: 'issue_list'; state: z.infer<typeof IssueStateSchema> | 'all'; labels: string[] }
  | ({ kind: 'issue_create'; title: string; labels: string[] } & Body)
  | ({ kind: 'issue_comment' } & Numbered & Body);
export type ForgeToolName = ForgeAction['kind'];
export type ForgeToolContext = Omit<GitToolContext, 'allowHost'>;
export type ForgeCard = Extract<MessageBlockEntity, { type: 'pull-request' | 'issue' | 'ci' }>;
export interface ForgeToolResult {
  output: object;
  blocks?: ForgeCard[];
}
export interface ForgePolicy extends IntegrationAccessRows {
  scopeEnabled(id: string, scopeId: string): boolean;
}
export interface ForgeAccess {
  accountId: string;
  integrationId: string;
  origin: string;
  grant: IntegrationGrantView;
}
export interface ForgePlan extends ForgeAccess {
  binding: string;
  target: string;
  repoId: string;
  nonAtomicHead?: string;
  perform(signal: AbortSignal, check: () => void, retry: boolean): Promise<ForgeToolResult>;
}
export interface AgentForge {
  access(name: ForgeToolName, owner: GitToolOwner, stepId?: string): ForgeAccess | null;
  prepare(action: ForgeAction, ctx: ForgeToolContext, signal: AbortSignal): Promise<ForgePlan>;
}
type WaitCall = Pick<ForgeToolContext, 'runId' | 'agentId' | 'sessionId'> &
  Pick<ForgeAccess, 'integrationId' | 'accountId'>;
export interface ForgeAccountWait {
  hold(call: WaitCall, signal: AbortSignal): void;
  request(call: WaitCall, signal: AbortSignal): Promise<void>;
}
export type ForgeAgentTools = (
  git: ProjectGitTools,
  policy: ForgePolicy,
  wait?: ForgeAccountWait,
) => AgentForge;
