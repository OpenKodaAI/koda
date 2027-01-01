import type { Agent } from '@koda/contracts/entities/agent';
import type { Conversation } from '@koda/contracts/entities/conversation';

/** How long the members take to read a message before the first one answers. */
export const LISTENING_MS = 900;

const EVERYBODY =
  /\b(everyone|everybody|all of you|you all|team|todos|todo mundo|pessoal|time|equipe)\b/iu;

/** What the message is about, by the role that covers it. The real Core asks a model (L19 §5.1.1). */
const COVERS: readonly (readonly [role: RegExp, about: RegExp])[] = [
  [
    /design/i,
    /\b(design|layout|colou?rs?|contrast|button|icon|cor(es)?|botão|ícone|contraste)\b/iu,
  ],
  [/research/i, /\b(research|competitors?|market|sources?|pesquisa|concorrentes?|mercado)\b/iu],
  [/build/i, /\b(build it|bug|code|fix|endpoint|código|corrigir|corrija)\b/iu],
  [/review/i, /\b(review|revisar|revise|revisão)\b/iu],
  [/docs/i, /\b(docs|changelog|release notes|documentação|notas)\b/iu],
  [/ci/i, /\b(ci|pipeline|tests?|testes?|deploy)\b/iu],
];

/** The members that answer a message which names nobody; the lead when it concerns nobody else. */
export function answerersOf(
  conversation: Conversation,
  agents: readonly Agent[],
  text: string,
): Agent['id'][] {
  const members = conversation.agentIds.flatMap(
    (id) => agents.find((agent) => agent.id === id && agent.state !== 'archived') ?? [],
  );
  if (EVERYBODY.test(text)) return members.map((agent) => agent.id);
  const named = members.filter((agent) =>
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}_-]+/u)
      .includes(agent.name.toLowerCase()),
  );
  const covering = members.filter((agent) =>
    COVERS.some(([role, about]) => role.test(agent.role) && about.test(text)),
  );
  return (named.length > 0 ? named : covering).map((agent) => agent.id);
}
