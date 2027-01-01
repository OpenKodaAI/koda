import type { RunView, StepView } from '@koda/contracts/entities/session';
import { checkFormValues, type AnswerValue, type AskField } from '@koda/contracts/lib/form-answer';
import type { InputOf } from '../../procedures';
import { fail, result } from '../kernel';
import type { Question } from '../simulator/questions';
import type { MockRuns, RunSimDeps } from '../simulator/runs';
import type { MockState } from '../state';
import type { Server } from './server';
import { ok, ttl } from './shared';

export const documentText = 'Fixture document';
const fields: AskField[] = [{ id: 'section', kind: 'text', label: 'Section', required: true }];
type Response = InputOf<'mcp.respondElicitation'>;
type Outcome = Response['action'] | 'expired';
export interface DocumentRead {
  clientId: string;
  serverId: Server['view']['id'];
  configHash: string;
  revision: number;
  name: string;
  agentId: RunView['agentId'];
  runId: RunView['id'];
  sessionId: RunView['sessionId'];
  stepId: StepView['id'];
  messageId: NonNullable<StepView['messageId']>;
  outcome?: Outcome;
  blobId?: string;
}

function availableTo({ view, config }: Server, agentId: string) {
  if (view.origin !== 'user' || config.hostId || view.accountId || !view.consentSummary)
    return false;
  if (view.attention || !view.enabled || view.status !== 'running') return false;
  const { scope } = view;
  return scope.kind === 'workspace' || (scope.kind === 'agent' && scope.id === agentId);
}

function supportsRead(row: Server, agentId: string, name: string) {
  if (!availableTo(row, agentId)) return false;
  const { tools } = row;
  const read = tools.find((tool) => tool.exposedName === name && tool.name === 'read_document');
  return (
    read?.state === 'approved' && read.enabled && read.risk.length === 1 && read.risk[0] === 'read'
  );
}

export function documentRead(
  state: MockState,
  run: RunView,
  step: StepView,
  clientId?: string,
): DocumentRead | undefined {
  if (!clientId || !step.toolName || !step.messageId || run.runtime !== 'native') return;
  const name = step.toolName;
  const choices = [...state.connections.servers.values()].filter((s) =>
    supportsRead(s, run.agentId, name),
  );
  const [server] = choices;
  if (!server || choices.length !== 1) return;
  return {
    clientId,
    serverId: server.view.id,
    configHash: server.view.configHash,
    // Every server change advances this journal, even a restart with the same configuration.
    revision: server.logs.head,
    name,
    agentId: run.agentId,
    runId: run.id,
    sessionId: run.sessionId,
    stepId: step.id,
    messageId: step.messageId,
  };
}

export function currentRead(deps: RunSimDeps, read: DocumentRead) {
  const { state, sessions } = deps;
  const server = state.connections.servers.get(read.serverId);
  if (
    !server ||
    server.logs.head !== read.revision ||
    server.view.configHash !== read.configHash ||
    !supportsRead(server, read.agentId, read.name)
  )
    return;
  const log = sessions.all().find((row) => row.sessionId === read.sessionId);
  if (!log) return;
  const conversation = state.conversations.get(log.conversationId);
  if (conversation?.status !== 'active' || conversation.leadAgentId !== read.agentId) return;
  if (!state.agents.some((a) => a.id === read.agentId && a.state !== 'archived')) return;
  const run = log.runs.find(
    (r) =>
      r.id === read.runId &&
      r.agentId === read.agentId &&
      r.sessionId === read.sessionId &&
      r.runtime === 'native',
  );
  return run ? { log, run, tools: state.tools } : undefined;
}

export function sourceMessage(
  { log, run, tools }: NonNullable<ReturnType<typeof currentRead>>,
  read: DocumentRead,
  status: 'running' | 'done',
) {
  // The run view retains only twenty steps. The tool log still owns the producing call.
  const step = tools.call(read.stepId);
  if (
    step.runId !== run.id ||
    step.sessionId !== read.sessionId ||
    step.status !== status ||
    step.toolName !== read.name
  )
    return;
  const row = log.messages.find((m) => m.runId === run.id && m.message.id === read.messageId);
  if (row?.sessionId !== read.sessionId) return;
  const { message } = row;
  if (message.author.kind !== 'agent' || message.author.agentId !== read.agentId) return;
  if (
    message.branch === 'rewound' ||
    message.status === 'deleted' ||
    message.status === 'superseded'
  )
    return;
  return message;
}

function validate({ action, values }: Response) {
  if (action === 'cancel' || action === 'decline') {
    if (values !== undefined) fail('rpc.invalid_input');
    return;
  }
  if (action !== 'accept' || !values || typeof values !== 'object' || Array.isArray(values))
    fail('rpc.invalid_input');
  try {
    checkFormValues(fields, values as Record<string, AnswerValue>);
  } catch {
    fail('rpc.invalid_input');
  }
}

interface Pending {
  read: DocumentRead;
  deadline: number;
  timer: unknown;
  answering?: boolean;
}

export class DocumentQuestions {
  private readonly pending = new Map<string, Pending>();
  constructor(
    private readonly deps: RunSimDeps,
    private readonly runs: MockRuns,
  ) {}

  ask(read: DocumentRead): Question {
    const { kernel } = this.deps;
    const id = kernel.newId('eli');
    const deadline = kernel.now() + ttl;
    const timer = kernel.timers.setTimeout(() => this.finish(id, 'expired'), ttl);
    this.pending.set(id, { read, deadline, timer });
    return {
      type: 'form',
      id,
      expiresAt: new Date(deadline).toISOString(),
      title: 'Which section should I read?',
      submitLabel: 'Read',
      fields,
    };
  }

  private current(id: string, clientId: string) {
    const entry = this.pending.get(id);
    if (!entry) fail('mcp.elicitation_expired');
    const { read, deadline } = entry;
    if (read.clientId !== clientId) fail('rpc.forbidden');
    const target = currentRead(this.deps, read);
    const message = target && sourceMessage(target, read, 'running');
    if (
      this.deps.kernel.now() >= deadline ||
      target?.run.state !== 'waiting_input' ||
      message?.status !== 'streaming' ||
      !message.blocks.some((block) => block.type === 'form' && block.id === id)
    ) {
      this.finish(id, 'expired');
      fail('mcp.elicitation_expired');
    }
    return entry;
  }

  async respond(input: Response, clientId: string) {
    const { id, action } = input;
    const entry = this.current(id, clientId);
    if (entry.answering) fail('mcp.elicitation_expired');
    validate(input);
    if (action === 'accept') {
      entry.answering = true;
      try {
        const blobId = await this.runs.apps.prepare();
        this.current(id, clientId);
        if (blobId) entry.read.blobId = blobId;
      } finally {
        entry.answering = false;
      }
    }
    this.finish(id, action);
    return result(ok, this.deps.kernel.head);
  }

  private finish(id: string, outcome: Outcome) {
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    this.deps.kernel.timers.clearTimeout(entry.timer);
    const { read } = entry;
    read.outcome = outcome;
    const found = this.deps.sessions.findBlock(id);
    const player = this.runs.player(read.runId);
    if (!player || found?.stored.runId !== read.runId || found.stored.sessionId !== read.sessionId)
      return;
    const { log, stored, index, block } = found;
    if (block.type !== 'form') return;
    const expired = outcome === 'expired';
    const closedReason = expired
      ? ('expired' as const)
      : outcome === 'cancel'
        ? ('cancelled' as const)
        : undefined;
    const resolved = closedReason
      ? { ...block, closedReason, expiresAt: this.deps.kernel.iso() }
      : { ...block, submitted: true };
    player.inputAnswered(index, resolved, expired);
    this.deps.sessions.updateBlock(log, stored, index, resolved, 'mcp.respondElicitation');
  }

  expire(matches: (read: DocumentRead) => boolean) {
    this.runs.apps.invalidate(matches);
    for (const [id, { read }] of this.pending) if (matches(read)) this.finish(id, 'expired');
  }
}
