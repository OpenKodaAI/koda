import type { TFunction } from 'i18next';
import type { GuardrailRule } from './types';
import { translateMessage } from '@/shared/i18n/translate-message';

/** What a rule matches, in words. The Core names the access by its code. */
export function rulePreview(t: TFunction<'settings'>, rule: GuardrailRule): string {
  const { key, params } = rule.preview;
  const access = params?.['access'];
  return translateMessage({
    key,
    params: {
      ...params,
      ...(typeof access === 'string' ? { access: t(`safety.access.${access}`) } : {}),
    },
  }).trim();
}

/** The rest of the rule: whose it is, when it holds and where it came from. */
export function ruleFacts(
  t: TFunction<'settings'>,
  rule: GuardrailRule,
  agentName: string | undefined,
): string[] {
  const { matcher } = rule;
  return [
    t(`safety.effect.${rule.effect}`),
    rule.agentId === null ? t('safety.allAgents') : (agentName ?? t('safety.unknownAgent')),
    matcher.kind === 'command' && matcher.rest === 'any' ? t('safety.rules.anyRest') : '',
    rule.automationId ? t('safety.rules.oneAutomation') : '',
    rule.effect === 'allow'
      ? t(rule.appliesUnattended ? 'safety.rules.unattended' : 'safety.rules.attendedOnly')
      : '',
    rule.matchCount
      ? t('safety.rules.matched', { count: rule.matchCount })
      : t('safety.rules.neverMatched'),
  ].filter(Boolean);
}
