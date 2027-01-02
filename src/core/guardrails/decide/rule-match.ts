import { expandedCommands, type CommandLine } from '../argv/types';
import { inAny, insideGit, isDenylisted } from '../paths/scope';
import {
  commandMatches,
  hostMatches,
  isPathRule,
  opaqueLineMentions,
  pathMatches,
  recipientMatches,
} from '../rules/matchers';
import { readsWhatItChanges, type Analysis } from './analyse';
import type { CallFacts, CompiledRule, PolicyContext } from './types';

/**
 * Which user rule matches a call (L09 §5.7.1, §5.7.2). Ask rules match any simple command or
 * inner command (and opaque lines by program word); allow rules need every simple command of a
 * non-opaque line to match as written, with no leading assignment and safe redirections.
 */

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
};

/** Does `rule` match the call at all (ask semantics: any part of it)? */
function matchesAny(rule: CompiledRule, call: CallFacts, a: Analysis, ctx: PolicyContext): boolean {
  const m = rule.matcher;
  switch (m.kind) {
    case 'tool':
      return rule.toolName === call.toolName;
    case 'command': {
      const line = a.line;
      if (!line) return false;
      if (line.opaque && opaqueLineMentions(m.program, line.words, line.target)) return true;
      return [line, ...(a.outer ? [a.outer] : [])].some((one) =>
        expandedCommands(one).some((c) => commandMatches(m, c, one.target, rule.effect)),
      );
    }
    case 'literal_path':
    case 'path':
      // Ask-on-write rules predate separate delete access and must keep their protection.
      return a.paths.some(
        (p) =>
          pathMatches(
            m,
            p.path,
            p.access === 'delete' && m.access === 'write' ? 'write' : p.access,
            ctx.matchEnv,
          ) ||
          (readsWhatItChanges(call) && pathMatches(m, p.path, 'read', ctx.matchEnv)),
      );
    case 'host':
      return call.urls.some((url) => {
        const host = hostOf(url);
        return host !== null && hostMatches(m, host);
      });
    case 'recipient':
      return call.recipient !== null && recipientMatches(m, call.recipient);
  }
}

export function matchingAskRule(
  call: CallFacts,
  a: Analysis,
  ctx: PolicyContext,
): CompiledRule | null {
  return ctx.rules.find((r) => r.effect === 'ask' && matchesAny(r, call, a, ctx)) ?? null;
}

/** A line is allowed by rules only if every simple command and redirection passes (§5.7.2). */
function lineAllowed(
  rules: readonly CompiledRule[],
  a: Analysis,
  ctx: PolicyContext,
  line: CommandLine | null = a.line,
): CompiledRule | null {
  if (!line || line.commands.length === 0) return null;
  if (line.opaque) {
    // Only an exact full-argv rule matches a lone command-string wrapper (§5.7.1).
    const only = line.commands[0];
    if (!line.exactArgv || !only) return null;
    return (
      rules.find(
        (r) =>
          r.matcher.kind === 'command' &&
          r.matcher.rest === 'none' &&
          commandMatches(r.matcher, only, line.target),
      ) ?? null
    );
  }
  let first: CompiledRule | null = null;
  const ci = ctx.scope.caseInsensitive;
  for (const command of line.commands) {
    if (command.assignments.length > 0 || command.program === null) return null;
    const rule = rules.find(
      (r) => r.matcher.kind === 'command' && commandMatches(r.matcher, command, line.target),
    );
    if (!rule) return null;
    first ??= rule;
    for (const redirect of command.redirects) {
      if (redirect.op === '2>&1') continue;
      const target = redirect.target;
      if (!target?.literal) return null;
      if (redirect.op !== '<' && target.text === '/dev/null') continue;
      const abs = a.judge.resolve(target.text);
      if (redirect.op === '<') {
        if (!inAny(abs, ctx.scope.read, ci) || isDenylisted(abs, ctx.scope)) return null;
      } else if (!inAny(abs, ctx.scope.write, ci) || insideGit(abs)) {
        return null;
      }
    }
  }
  return first;
}

/** The allow rule that allows the whole call, or null (§5.2 step 25; `unattended`: step 22). */
export function matchingAllowRule(
  call: CallFacts,
  a: Analysis,
  ctx: PolicyContext,
  unattendedOnly = false,
): CompiledRule | null {
  const rules = ctx.rules.filter(
    (r) =>
      r.effect === 'allow' &&
      (!unattendedOnly || r.appliesUnattended) &&
      // It allows clean messages alone, which step 10a decides, and nothing else of that server.
      !(r.ofAutomation && r.matcher.kind === 'recipient'),
  );
  if (rules.length === 0) return null;
  // A rule may name the whole line with its shell, as "Always allow" stored it before R5843.
  if (a.outer) {
    const whole = lineAllowed(rules, a, ctx, a.outer);
    if (whole) return whole;
  }
  if (a.line) return lineAllowed(rules, a, ctx);
  const byTool = rules.find((r) => r.matcher.kind === 'tool' && r.toolName === call.toolName);
  if (byTool) return byTool;
  // A host or path allow-list cannot grant a Git ref write or permission to run hooks.
  if (call.git && a.classes.some((c) => c !== 'read')) return null;
  // Every kind of target the call has must be covered by a rule (adv-m3 guardrails #19): a
  // recipient or host rule says nothing about the paths of the same call.
  if (!call.recipient && call.urls.length === 0 && a.paths.length === 0) return null;
  let first: CompiledRule | null = null;
  if (call.recipient) {
    const recipient = call.recipient;
    const rule = rules.find(
      (r) => r.matcher.kind === 'recipient' && recipientMatches(r.matcher, recipient),
    );
    if (!rule) return null;
    first = rule;
  }
  for (const url of call.urls) {
    const host = hostOf(url);
    const rule =
      host === null
        ? undefined
        : rules.find((r) => r.matcher.kind === 'host' && hostMatches(r.matcher, host));
    if (!rule) return null;
    first ??= rule;
  }
  for (const p of a.paths) {
    const rule = rules.find(
      (r) => isPathRule(r.matcher) && pathMatches(r.matcher, p.path, p.access, ctx.matchEnv),
    );
    if (!rule) return null;
    first ??= rule;
  }
  return first;
}

/** Step 18's exception: an active allow `path` rule with `access: 'read'` matches the file. */
export function readRuleFor(path: string, ctx: PolicyContext): CompiledRule | null {
  return (
    ctx.rules.find(
      (r) =>
        r.effect === 'allow' &&
        isPathRule(r.matcher) &&
        pathMatches(r.matcher, path, 'read', ctx.matchEnv),
    ) ?? null
  );
}
