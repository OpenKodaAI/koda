import type { CallFacts, PolicyContext } from '../decide/types';
import type { IntegrationDecision, RunPolicyFacts } from '../ports';
import { recipientMatches } from '../rules/matchers';
import { normaliseUrl } from '../taint/run-urls';

const recordWrites = new Set(['remember', 'forget_memory', 'create_skill', 'revise_skill']);
export function protectRecord(
  call: CallFacts,
  facts: RunPolicyFacts,
  args: Readonly<Record<string, unknown>>,
) {
  const external = facts.instructionSource === 'external';
  const global = call.toolName === 'create_skill' && args.scope === 'global';
  if (global || (external && recordWrites.has(call.toolName))) {
    call.protectedRecord = { reason: 'protected_record', external, global };
  }
}
/**
 * A send to a recipient that the person chose in the editor of this automation (§5.14). While the
 * run is tainted its content has to be clean too: a stranger's link or file asks.
 */
function toChosenRecipient(
  { toolName, recipient, urls }: CallFacts,
  { plain = false }: IntegrationDecision,
  { automation }: RunPolicyFacts,
  ctx: PolicyContext,
): boolean {
  if (!automation || !recipient) return false;
  const chosen = ctx.rules.some(
    ({ effect, matcher, toolName: only, ofAutomation, appliesUnattended }) =>
      effect === 'allow' &&
      (only === null || only === toolName) &&
      ofAutomation === true &&
      appliesUnattended &&
      matcher.kind === 'recipient' &&
      recipientMatches(matcher, recipient),
  );
  if (!chosen || ctx.taint !== 'tainted') return chosen;
  const written = new Set(automation.urls.map(normaliseUrl));
  const known = (url: string) => {
    const normal = normaliseUrl(url);
    return ctx.urlFree(url) || (normal !== null && written.has(normal));
  };
  return plain && urls.every(known);
}

export function integrationCall(
  call: CallFacts,
  decision: IntegrationDecision | null,
  facts: RunPolicyFacts,
  ctx: PolicyContext,
) {
  if (!decision || decision.grant.access === 'off') {
    call.notExposed = true;
    return;
  }
  const external = facts.instructionSource === 'external';
  const read = call.classes.every((c) => c === 'network' || c === 'read');
  const message =
    call.classes.includes('send') &&
    call.classes.every((c) => ['read', 'write', 'send', 'network'].includes(c));
  const reply = message && decision.replyInPlace === true;
  call.grantBorrowed = decision.borrowed === true;
  call.externalRead = external && read;
  call.replyInPlace = reply;
  call.recipient = decision.recipient ?? call.recipient;
  call.urls = [...new Set([...call.urls, ...(decision.urls ?? [])])];
  call.preauthorisedSend = reply || (message && toChosenRecipient(call, decision, facts, ctx));
}
