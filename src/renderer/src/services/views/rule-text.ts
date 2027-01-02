import type { Approval } from '@koda/contracts/entities/approval';
import type { RuleFields, RuleMatcher } from '@koda/contracts/entities/guardrails';
import type { MessageRef } from '@koda/contracts/errors';
import type { Translate } from './agents';
import { toolTitle } from './tool-title';

const PREVIEW = 'guardrails.rule.preview';

function subject(matcher: RuleMatcher, toolName: string, translate: Translate): MessageRef {
  const access = (code: string) => translate({ key: `guardrails.rule.access.${code}` });
  switch (matcher.kind) {
    case 'command':
      return {
        key: `${PREVIEW}.command`,
        params: { program: matcher.program, args: matcher.args.join(' ') },
      };
    case 'literal_path':
      return {
        key: `${PREVIEW}.${matcher.scope}`,
        params: { path: matcher.path, access: access(matcher.access) },
      };
    case 'path':
      return {
        key: `${PREVIEW}.path`,
        params: { glob: matcher.glob, access: access(matcher.access) },
      };
    case 'host':
      return { key: `${PREVIEW}.host`, params: { host: matcher.host } };
    case 'recipient':
      return { key: `${PREVIEW}.recipient`, params: { target: matcher.target } };
    case 'tool':
      return { key: `${PREVIEW}.tool`, params: { toolName: toolTitle(toolName) } };
  }
}

/** What "Always allow" would allow from then on, and for whom (L09 §5.7.1). */
export function proposedRuleText(rule: RuleFields, translate: Translate): string {
  const { matcher } = rule;
  const who = (rule.agentId ?? null) === null ? 'everyone' : 'agent';
  const any = matcher.kind === 'command' && matcher.rest === 'any' ? 'Any' : '';
  return translate({
    key: `guardrails.rule.proposed.${who}${any}`,
    params: { rule: translate(subject(matcher, rule.toolName ?? '', translate)).trim() },
  });
}

/**
 * What became of the rule of an "Always allow" (L09 §5.8.2 item 5, §5.8.3), when it does not count
 * from now on. An answer to a question of a host never makes a rule here.
 */
export function ruleNotice(value: Approval & { ruleCreated: boolean }): MessageRef | undefined {
  if (value.answer !== 'always-allow' || value.hostId) return undefined;
  if (!value.ruleCreated) return { key: 'guardrails.rule.notSaved' };
  return value.answeredBy === 'local-desktop' ? undefined : { key: 'guardrails.rule.toConfirm' };
}
