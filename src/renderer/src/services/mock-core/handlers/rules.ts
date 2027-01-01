import type { EgressHost, GuardrailRule, RuleFields } from '@koda/contracts/entities/guardrails';
import type { InputOf } from '../../procedures';
import { fail, optionalKey, result, str } from '../kernel';
import { MOCK_SETTINGS_ENV } from '../settings-defaults';
import { paginate } from './lists';
import type { MockContext, MockHandlers } from './types';

const HOST = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const MAX_RULES = 500;
const MAX_HOSTS = 500;

function preview({
  matcher,
  toolName,
  effect,
  appliesUnattended,
}: RuleFields): GuardrailRule['preview'] {
  if (appliesUnattended && effect !== 'allow') fail('rule.invalid_matcher');
  if (matcher.kind !== 'tool' && toolName) fail('rule.invalid_matcher');
  const key = `guardrails.rule.preview.${matcher.kind}`;
  switch (matcher.kind) {
    case 'command': {
      const { program, args, rest } = matcher;
      if (/\s/.test(program)) fail('rule.invalid_matcher');
      if (
        rest === 'any' &&
        /^(env|sudo|sh|bash|zsh|cmd|pwsh|powershell)(\.exe)?$/i.test(
          program.split(/[\\/]/).at(-1) ?? '',
        )
      )
        fail('rule.too_broad');
      return { key, params: { program, args: args.join(' '), rest } };
    }
    case 'literal_path':
    case 'path': {
      const literal = matcher.kind === 'literal_path';
      const pattern = literal ? matcher.path : matcher.glob.replaceAll('\\', '/');
      const home = String(MOCK_SETTINGS_ENV.homeDir);
      const path = pattern.replace(/^~(?=\/|$)/, home);
      const base = (literal ? path : (path.split(/[*?]/)[0] ?? '')).replace(/\/+$/, '');
      if (!base || /^[A-Za-z]:$/.test(base) || base === home || home.startsWith(base + '/'))
        fail('rule.too_broad');
      return literal
        ? {
            key: `guardrails.rule.preview.${matcher.scope}`,
            params: { path: matcher.path, access: matcher.access },
          }
        : { key, params: { glob: matcher.glob, access: matcher.access } };
    }
    case 'host':
      if (matcher.host.startsWith('*') && !matcher.host.startsWith('*.')) fail('rule.too_broad');
      if (!HOST.test(matcher.host.replace(/^\*\./, ''))) fail('rule.invalid_matcher');
      return { key, params: { host: matcher.host } };
    case 'recipient':
      return { key, params: { target: matcher.target } };
    case 'tool':
      if (!toolName || toolName === 'shell' || toolName === 'render_block')
        fail('rule.invalid_matcher');
      return { key, params: { toolName } };
  }
}

function existing(ctx: MockContext, id: string) {
  const row = ctx.state.policy.rules.get(id);
  if (!row) fail('rpc.not_found', id);
  return row;
}

export function saveRule(
  ctx: MockContext,
  fields: RuleFields,
  prior?: GuardrailRule,
  source: GuardrailRule['source'] = 'settings',
) {
  const { policy, automations } = ctx.state;
  const automationId = prior?.automationId ?? fields.automationId ?? null;
  // It cannot move to another automation (L09 §5.14), and one that is gone gets no rule.
  if (prior && fields.automationId !== undefined && fields.automationId !== prior.automationId)
    fail('rule.invalid_matcher');
  if (automationId !== null && !automations.rows.has(automationId))
    fail('rpc.not_found', 'automation');
  const label = preview(fields);
  if (!prior && policy.rules.size >= MAX_RULES) fail('rule.limit_reached');
  if (fields.effect === 'allow' && fields.enabled !== false && ctx.state.vault.state !== 'unlocked')
    fail('vault.locked');
  const rule: GuardrailRule = {
    id: prior?.id ?? ctx.kernel.newId('rul'),
    agentId: fields.agentId ?? null,
    automationId,
    effect: fields.effect,
    matcher: fields.matcher,
    toolName: fields.toolName ?? null,
    appliesUnattended: fields.appliesUnattended ?? false,
    status: 'active',
    source: prior?.source ?? (automationId === null ? source : 'automation_editor'),
    enabled: fields.enabled ?? true,
    matchCount: prior?.matchCount ?? 0,
    lastMatchedAt: prior?.lastMatchedAt ?? null,
    createdAt: prior?.createdAt ?? ctx.kernel.iso(),
    preview: label,
  };
  policy.rules.set(rule.id, rule);
  ctx.state.audit(prior ? 'rule.updated' : 'rule.created', 'rule', rule.id);
  return result(rule, ctx.kernel.change('guardrails', rule.id));
}

/** The rules of an automation go with it. */
export function dropRulesOf(ctx: MockContext, automationId: string): void {
  for (const rule of [...ctx.state.policy.rules.values()])
    if (rule.automationId === automationId) dropRule(ctx, rule.id);
}

function dropRule(ctx: MockContext, id: string) {
  const rule = existing(ctx, id);
  ctx.state.policy.rules.delete(rule.id);
  ctx.state.audit('rule.deleted', 'rule', rule.id);
  return result({ ok: true }, ctx.kernel.change('guardrails', rule.id, 'delete'));
}

function egress(input: InputOf<'guardrails.addEgressHost'>, ctx: MockContext, remove: boolean) {
  const host = input.host.trim().toLowerCase().replace(/\.$/, '');
  const scope = input.scope;
  const scopeId = scope === 'global' ? null : (input.scopeId ?? null);
  if (!HOST.test(host) || /^[0-9.]+$/.test(host) || (scope !== 'global' && !scopeId))
    fail('egress.invalid_host');
  const { hosts } = ctx.state.policy;
  const old = hosts.find(
    (row) => row.host === host && row.scope === scope && row.scopeId === scopeId,
  );
  if (remove) {
    if (old) hosts.splice(hosts.indexOf(old), 1);
  } else {
    if (ctx.state.vault.state !== 'unlocked') fail('vault.locked');
    if (hosts.filter((row) => row.source === 'user').length >= MAX_HOSTS)
      fail('egress.limit_reached');
    const row: EgressHost = {
      host,
      scope,
      scopeId,
      class: input.class,
      source: 'user',
      createdAt: old?.createdAt ?? ctx.kernel.iso(),
    };
    if (old) hosts[hosts.indexOf(old)] = row;
    else hosts.push(row);
  }
  return result({ ok: true }, ctx.kernel.change('guardrails', host, remove ? 'delete' : 'upsert'));
}

export const ruleHandlers: MockHandlers = {
  'guardrails.rules': (input, ctx) => {
    const rows = [...ctx.state.policy.rules.values()]
      .filter((row) => input.agentId === undefined || input.agentId === row.agentId)
      .filter((row) => input.automationId === undefined || input.automationId === row.automationId);
    return paginate(rows, input, MAX_RULES, MAX_RULES);
  },
  'guardrails.createRule': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'guardrails.createRule', () =>
      saveRule(ctx, input.rule as RuleFields),
    ),
  'guardrails.updateRule': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'guardrails.updateRule', () => {
      const old = existing(ctx, str(input, 'ruleId'));
      return saveRule(ctx, { ...old, ...(input.rule as Partial<RuleFields>) }, old);
    }),
  'guardrails.deleteRule': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'guardrails.deleteRule', () =>
      dropRule(ctx, str(input, 'ruleId')),
    ),
  'guardrails.confirmRule': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'guardrails.confirmRule', () => {
      const row = existing(ctx, str(input, 'ruleId'));
      if (row.status !== 'pending_confirmation') fail('rule.not_pending');
      return input.accept ? saveRule(ctx, row, row) : dropRule(ctx, row.id);
    }),
  'guardrails.egress': (input, ctx) => {
    const rows = ctx.state.policy.hosts
      .filter((row) => input.scope === undefined || input.scope === row.scope)
      .filter((row) => input.scopeId === undefined || input.scopeId === row.scopeId);
    return paginate(rows, input, MAX_HOSTS, MAX_HOSTS);
  },
  'guardrails.addEgressHost': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'guardrails.addEgressHost', () =>
      egress(input as InputOf<'guardrails.addEgressHost'>, ctx, false),
    ),
  'guardrails.removeEgressHost': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'guardrails.removeEgressHost', () =>
      egress(input as InputOf<'guardrails.removeEgressHost'>, ctx, true),
    ),
};
