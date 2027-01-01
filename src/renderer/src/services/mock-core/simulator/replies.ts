import type { Agent } from '@koda/contracts/entities/agent';
import type { Conversation } from '@koda/contracts/entities/conversation';
import { computerScript } from './computer-scripts';
import type { Directive } from './directives';
import { answerersOf } from './listening';
import { MOCK_RUN_SCRIPTS, isScriptName, type RunScript } from './scripts';

/**
 * Who answers and what the scripted run does, moved from `features/chat/lib/canned-replies.ts`
 * into the mock Core (L30 §5.2). `fixture:<name>` (e.g. `fixture:writeNeedsApproval`) plays the
 * named run fixture, as the contract suites and tests do; any other text gets a believable canned
 * answer in the same script shape.
 */
export interface SimReply {
  clientId?: string;
  agentId: Agent['id'];
  script: RunScript;
  plan?: boolean;
  directive?: Directive;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Agents `@mentioned` in the text, in the order they first appear. */
export function mentionedAgents(text: string, agents: readonly Agent[]): Agent[] {
  if (agents.length === 0 || !text.includes('@')) return [];
  const names = [...agents]
    .sort((a, b) => b.name.length - a.name.length)
    .map((agent) => escapeRegExp(agent.name))
    .join('|');
  const found: Agent[] = [];
  for (const match of text.matchAll(new RegExp(`(^|[\\s(])@(${names})(?![\\w-])`, 'gi'))) {
    const name = (match[2] ?? '').toLowerCase();
    const agent = agents.find((candidate) => candidate.name.toLowerCase() === name);
    if (agent && !found.includes(agent)) found.push(agent);
  }
  return found;
}

/**
 * Picks which agent answers: an @mentioned member first, then any @mentioned agent (it has just
 * been brought into the conversation), then the lead, then the first member.
 */
export function respondingAgent(
  conversation: Conversation,
  agents: readonly Agent[],
  text: string,
): Agent['id'] | undefined {
  const mentioned = mentionedAgents(text, agents);
  const member = mentioned.find((agent) => conversation.agentIds.includes(agent.id));
  return (
    member?.id ??
    mentioned[0]?.id ??
    conversation.leadAgentId ??
    conversation.agentIds[0] ??
    agents[0]?.id
  );
}

function hash(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
  return Math.abs(h);
}

const chatReplies = [
  "On it. Here's the short version: the launch is still on track for Friday at 10:00, the pricing PR is the only open item, and Rune expects to land the last fix this afternoon. I'll post here the moment anything changes.",
  "Got it. I'll take care of this today and keep it small. You'll see the result in this conversation, with anything that needs your call at the top so you don't have to scroll.",
  "Makes sense. My suggestion: ship it behind the flag, watch the error rate for the first hour, then open it to everyone. If that works for you, I'll line it up with the rest of Friday's plan.",
];

const memberReplies = [
  'We are on track. My part is done, and the tests pass.',
  'I read the last change this morning. One comment left, and it does not block us.',
  'Nothing new from outside. I will tell you here if that changes.',
  'I can have a first version of what is missing here by this afternoon.',
];

const sessionReplies = [
  'Done. The change is small and covered by the existing tests, which all pass. I left the diff in the worktree so you can review it before I commit.',
  'Fixed. The validator now runs before the promo is applied, and I added two tests for the edge cases you mentioned. Everything is green locally.',
];

const text = (reply: string, output: number): RunScript => ({
  turns: [{ stream: [{ text: reply }], usage: { input: 1_200, output } }],
});

/** A coding session's reply: search, read, edit and test, then the summary. */
function sessionScript(reply: string): RunScript {
  const call = (name: string, args: Record<string, unknown>) => ({ toolCall: { name, args } });
  return {
    turns: [
      {
        stream: [
          call('search', { query: 'applyPromo' }),
          call('read_file', { path: 'src/checkout/promo.ts' }),
          call('edit_file', { path: 'src/checkout/promo.ts' }),
          call('shell', { command: 'pnpm test checkout' }),
        ],
        usage: { input: 2_400, output: 160 },
      },
      {
        when: { toolResultFor: 'shell' },
        stream: [{ text: reply }],
        usage: { input: 3_100, output: 60 },
      },
    ],
  };
}

const EVERYONE = /(^|[\s(])@everyone(?![\w-])/i;

export interface SimReplies {
  /** One after another in the same queue. */
  replies: [SimReply, ...SimReply[]];
  /** The members read the message first, and then these answer in place of the lead (L19 §5.1.1). */
  heardBy?: SimReply[];
}

/** Everybody who answers a message of a person (L19 §5.1). */
export function repliesFor(
  conversation: Conversation,
  agents: readonly Agent[],
  message: string,
  everyoneListens: boolean,
): SimReplies | undefined {
  const first = replyFor(conversation, agents, message);
  if (!first) return undefined;
  const said = message.trim();
  // Each member says something of its own.
  const as = (id: Agent['id'], index: number): SimReply => {
    const line = memberReplies[index % memberReplies.length] ?? '';
    return id === first.agentId ? first : { ...first, agentId: id, script: text(line, 30) };
  };
  if (conversation.kind !== 'channel' || /^(fixture:|\/)/.test(said)) return { replies: [first] };
  if (EVERYONE.test(said)) {
    const [one, ...rest] = conversation.agentIds.map(as);
    return one ? { replies: [one, ...rest] } : { replies: [first] };
  }
  const mentioned = mentionedAgents(said, agents).map((agent) => agent.id);
  if (mentioned.length > 0)
    return {
      replies: [first, ...mentioned.filter((id) => id !== first.agentId).map(as)],
    };
  if (!everyoneListens || conversation.agentIds.length < 2) return { replies: [first] };
  return { replies: [first], heardBy: answerersOf(conversation, agents, said).map(as) };
}

/** The script a message starts (L30 §5.2): a named fixture or a canned answer. */
export function replyFor(
  conversation: Conversation,
  agents: readonly Agent[],
  message: string,
): SimReply | undefined {
  const agentId = respondingAgent(conversation, agents, message);
  if (!agentId) return undefined;
  const trimmed = message.trim();
  const fixture = /^fixture:(\w+)$/.exec(trimmed)?.[1];
  if (fixture && isScriptName(fixture)) return { agentId, script: MOCK_RUN_SCRIPTS[fixture] };
  const computer = fixture ? computerScript(fixture) : undefined;
  if (computer) return { agentId, script: computer };
  const plan = /^\/plan\s+\S/u.test(trimmed);
  const pick = hash(message);
  if (conversation.kind === 'session')
    return {
      agentId,
      plan,
      script: sessionScript(sessionReplies[pick % sessionReplies.length] ?? ''),
    };
  return { agentId, plan, script: text(chatReplies[pick % chatReplies.length] ?? '', 48) };
}
