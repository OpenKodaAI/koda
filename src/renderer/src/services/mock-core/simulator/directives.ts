import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import type { MessageEntity } from '@koda/contracts/entities/message';
import type { Skill } from '@koda/contracts/entities/skills';
import type { RunView } from '@koda/contracts/entities/session';
import type { DecisionExplain, ReasonCode } from '@koda/contracts/entities/guardrails';
import type { MockState } from '../state';
import { skillCommands } from '../context/skills';
import { conversationModel } from '../context/usage';
import { explain } from '../decisions';
import { fail } from '../kernel';
import { remember } from './remember';
import type { RunSimDeps } from './runs';
import type { ConversationLog } from './sessions';

export type Directive = { kind: 'remember' } | ({ kind: 'skill' } & Pick<Skill, 'id' | 'version'>);
const COMMANDS = ['clear', 'compact', 'remember', 'model', 'fork', 'plan', 'export', 'help'];
const reserved = new Set([...COMMANDS, 'review', 'task'].map((name) => '/' + name));

function available(state: MockState, conversationId: string, agentId: RunView['agentId']) {
  const { native, c } = conversationModel(state, conversationId);
  if (!native || c.origin === 'import') return [];
  return skillCommands(state, agentId).filter((command) => !reserved.has(command.name));
}

export function slashCommands(state: MockState, conversationId: string) {
  const { native, runtimeCompact, agent } = conversationModel(state, conversationId);
  const commands = COMMANDS.filter((id) => native || runtimeCompact || id !== 'compact').map(
    (id) => ({
      id,
      name: '/' + id,
      description: 'chat.slash.' + id,
    }),
  );
  return agent ? [...commands, ...available(state, conversationId, agent.id)] : commands;
}

function command(text: string) {
  const match = /^\/([\w-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!match) return;
  return { name: match[1], argument: match[2]?.trim() };
}

export function directiveFor(
  state: MockState,
  conversationId: string,
  agentId: RunView['agentId'],
  text: string,
): Directive | undefined {
  const cmd = command(text);
  if (!cmd) return;
  if (cmd.name === 'remember') {
    if (!cmd.argument || cmd.argument.length > 4000) fail('memory.invalid');
    return { kind: 'remember' };
  }
  const skill = available(state, conversationId, agentId).find(
    (row) => row.name === '/' + cmd.name,
  );
  if (skill)
    return { kind: 'skill', id: skill.id, version: state.skills.get(skill.id).skill.version };
}

type Mode = RunView['permissionMode'];
const modes: readonly Mode[] = ['plan', 'ask', 'auto-edit', 'full-access'];
export function restrictedMode(...limits: (Mode | null)[]): Mode {
  return modes.find((mode) => limits.includes(mode)) ?? 'plan';
}

export function memoryDecision(
  state: MockState,
  run: RunView,
  check: DecisionExplain,
): DecisionExplain {
  if (check.decision === 'deny') return check;
  const agent = state.agent(run.agentId);
  const mode = restrictedMode(
    run.permissionMode,
    agent.permissions.mode,
    state.conversation(run.conversationId).permissionMode,
  );
  if (!agent.memoryEnabled || mode === 'plan')
    return {
      decision: 'deny',
      reasons: [mode === 'plan' ? 'mode_plan' : 'not_exposed'],
      alwaysOffered: false,
    };
  const reasons: ReasonCode[] = check.decision === 'ask' ? [...check.reasons] : [];
  if (mode === 'ask') reasons.push('mode_ask');
  if (run.sessionTaint !== 'clean') reasons.push('tainted_persistent');
  return reasons.length ? { ...check, decision: 'ask', reasons, alwaysOffered: false } : check;
}

function triggeringText(log: ConversationLog, run: RunView) {
  const input = log.messages.find(
    (row) => row.sessionId === run.sessionId && row.message.id === run.inputMessageId,
  )?.message;
  if (
    !input ||
    input.author.kind !== 'user' ||
    input.branch === 'rewound' ||
    (input.status !== undefined && input.status !== 'complete')
  )
    fail('guardrail.denied');
  const first = input.blocks[0];
  if (first?.type !== 'text') fail('guardrail.denied');
  return first.markdown;
}

/** Recheck both when the command reaches the front of the queue and after any approval. */
export function checkSkill(
  state: MockState,
  log: ConversationLog,
  run: RunView,
  directive: Directive,
) {
  if (directive.kind !== 'skill') return;
  const current = directiveFor(state, run.conversationId, run.agentId, triggeringText(log, run));
  if (
    current?.kind !== 'skill' ||
    current.id !== directive.id ||
    current.version !== directive.version
  )
    fail('skill.not_available');
}

/** Re-read the initiating message. The queue never owns a copy of a memory or a skill body. */
export function applyDirective(
  deps: RunSimDeps,
  log: ConversationLog,
  run: RunView,
  messageId: MessageEntity['id'] | undefined,
  directive: Directive,
  previous: ReasonCode[] = [],
): MessageBlockEntity | undefined {
  const { state } = deps;
  if (!messageId) fail('guardrail.denied');
  if (directive.kind === 'skill') {
    checkSkill(state, log, run, directive);
    return;
  }
  const cmd = command(triggeringText(log, run));
  if (cmd?.name === 'remember' && cmd.argument) {
    const current = memoryDecision(
      state,
      run,
      explain(state, { name: 'remember', agentId: run.agentId, args: {} }, false),
    );
    if (current.decision === 'deny') fail('guardrail.denied');
    const reasons = [
      ...new Set([...previous, ...(current.decision === 'ask' ? current.reasons : [])]),
    ];
    return remember({ deps, log, run, messageId, reasons }, cmd.argument);
  }
  fail('guardrail.denied');
}
