import type { ReasonCode, RuleFields } from '@koda/contracts/entities/guardrails';
import type { ToolClass } from '@koda/contracts/entities/tool';
import type { Id } from '@koda/contracts/ids';
import { inAny, isDenylisted, isWithin } from '../paths/scope';
import { isPathRule, pathTooBroad } from '../rules/matchers';
import { proposeRule } from '../rules/propose';
import { analyse, sandboxApplies, type Analysis } from './analyse';
import { baseOutcome } from './base-table';
import { matchingAllowRule, matchingAskRule, readRuleFor } from './rule-match';
import { SENSITIVE, fullAccess, has, isAction, ruledCommand, sensitiveClass } from './traits';
import type { CallFacts, Evaluation, PolicyContext } from './types';

/**
 * The decision algorithm of L09 §5.2, steps 0–27 and 10a, as one pure function. The first step
 * that yields `deny` ends evaluation; `ask` reasons accumulate up to step 24; then an allow rule
 * (25), first use (26) and the base table (27). Synchronous and allocation-light (§8).
 */

const FLAGGED = ['send', 'spend', 'delete', 'publish'] as const;
const FIRST_USE = ['send', 'delete', 'publish', 'computer'] as const;
/** Step 20 threshold: more than 50 entries. */
const BULK = 50;
/** Ask reasons whose "Always allow" is offered (§5.2 last column). */
const OFFERED: ReadonlySet<ReasonCode> = new Set(['sensitive_file', 'new_recipient']);

/** The only reason that a grant for a site answers, for an address that the session has not seen. */
const NEW_ADDRESS: ReasonCode = 'tainted_new_url';
const outsideReadNetwork = (classes: readonly ToolClass[]) =>
  classes.some((c) => c !== 'read' && c !== 'network');
/** Sensitive read targets no active read `path` rule covers (step 18). */
const uncoveredSensitive = (a: Analysis, ctx: PolicyContext): string[] =>
  a.sensitiveReads.filter((path) => !readRuleFor(path, ctx));

function result(
  decision: Evaluation['decision'],
  reasons: ReasonCode[],
  a: Analysis,
  extra: Partial<Evaluation> = {},
): Evaluation {
  return {
    decision,
    reasons,
    ruleId: null,
    alwaysOffered: false,
    proposedRule: null,
    sessionOffered: false,
    classes: a.classes,
    targets: a.paths.map((p) => p.path),
    ...extra,
  };
}

function denyStep(call: CallFacts, a: Analysis, ctx: PolicyContext): ReasonCode | null {
  const ci = ctx.scope.caseInsensitive;
  const classes = a.classes;
  const writes = a.paths.filter((p) => p.access !== 'read');
  if (ctx.killEngaged) return 'killed'; // 0
  if (call.notExposed || (call.toolName === 'request_secret' && ctx.taint === 'tainted'))
    return 'not_exposed'; // 1
  if (call.audienceRefused) return 'audience'; // 2
  if (a.paths.some((p) => isDenylisted(p.path, ctx.scope))) return 'denylisted_path'; // 3
  if (call.fileTool && writes.some((p) => a.judge.insideGit(p.path))) return 'git_internal'; // 4
  // Every write target, a shell redirection's included (adv-m3 guardrails #19).
  if (ctx.restrictToOutputDir && writes.some((p) => !inAny(p.path, ctx.scope.write, ci))) {
    return 'outside_scope'; // 5
  }
  for (const cls of FLAGGED) {
    if (!has(classes, cls) || ctx.flags[cls]) continue;
    if (cls === 'delete' && call.persistence !== null) continue;
    if (isAction(call, classes)) continue; // It asks: the class is a guess from words (L23 §5.5).
    return `flag_${cls}`; // 6
  }
  if (ctx.grant?.access === 'read' && outsideReadNetwork(classes)) return 'grant_read_only'; // 7
  if (ctx.storageFull && writes.some((p) => isWithin(p.path, ctx.outputDir, ci)))
    return 'storage_full'; // 8
  const sandboxMissing =
    ctx.sandbox.required && !ctx.sandbox.active && !ctx.sandbox.allowUnsandboxed;
  if (has(classes, 'execute') && sandboxMissing) return 'sandbox_unavailable'; // 9
  if (baseOutcome(classes, location(a, ctx), ctx.mode) === 'deny') return `mode_${ctx.mode}`; // 10
  return null;
}

function location(a: Analysis, ctx: PolicyContext) {
  const ci = ctx.scope.caseInsensitive;
  return {
    readInside: a.paths
      .filter((p) => p.access === 'read')
      .every((p) => inAny(p.path, ctx.scope.read, ci)),
    writeInside: a.paths
      .filter((p) => p.access !== 'read')
      .every((p) => inAny(p.path, ctx.scope.write, ci)),
  };
}

function askSteps(
  call: CallFacts,
  a: Analysis,
  ctx: PolicyContext,
  marked: boolean,
): { reasons: ReasonCode[]; ruleId: string | null } {
  const reasons: ReasonCode[] = [];
  const classes = a.classes;
  const free = fullAccess(call, ctx);
  const tainted = ctx.taint === 'tainted' && !free;
  const askRule = matchingAskRule(call, a, ctx);
  if (askRule) reasons.push('rule_ask'); // 11
  const replyException = marked && call.replyInPlace && ctx.grant?.replyInPlace === true;
  if (ctx.grant?.askFirst && outsideReadNetwork(classes) && !replyException)
    reasons.push('grant_ask_first'); // 12
  // The catalogue can raise parser risk. Re-evaluate the effective set also on approval retries.
  if (call.toolName === 'postgres__execute' && has(classes, 'delete'))
    reasons.push('sql_write_review');
  if (has(classes, 'spend')) reasons.push('spend'); // 13
  if (isAction(call, classes))
    for (const cls of FLAGGED)
      if (has(classes, cls) && !ctx.flags[cls]) reasons.push(`flag_${cls}`);
  const ruled = () => ruledCommand(a) && matchingAllowRule(call, a, ctx) !== null;
  if (tainted && !marked && sensitiveClass(classes) && !ruled()) {
    const onlyComputer =
      classes.filter((c) => SENSITIVE.has(c)).every((c) => c === 'computer') &&
      !(has(classes, 'write') && has(classes, 'network'));
    if (!(call.computerOwnObservationOnly && onlyComputer)) reasons.push('tainted_sensitive'); // 14
  }
  // §5.15 effect 2: instruction-file writes are protected writes too, in every mode.
  if (ctx.taint !== 'clean' && (call.persistence !== null || a.instructionWrite))
    reasons.push('tainted_persistent'); // 15
  if (call.protectedRecord) reasons.push(call.protectedRecord.reason); // 16
  const instruction = a.instructionWrite && ctx.mode !== 'full-access';
  if (call.persistence === 'routine' || instruction || a.gitConfigWrite)
    reasons.push('persistent_instructions'); // 17
  // Every sensitive read target needs its own read rule (adv-m3 #9).
  if (uncoveredSensitive(a, ctx).length > 0 || a.scanFound) reasons.push('sensitive_file'); // 18
  if (!marked && call.recipient && has(classes, 'send') && !ctx.recipientKnown(call.recipient))
    reasons.push('new_recipient'); // 19
  const bulk =
    (call.deleteCount ?? 0) > BULK ||
    a.recursiveTargets.some((p) => ctx.countEntries(p, BULK + 1) > BULK);
  if (bulk) reasons.push('bulk_delete'); // 20
  // A push that may reach a branch the agent must not touch is shown, whatever the mode.
  if (a.dangerous || (a.publishReview && !(free && ctx.flags.publish)))
    reasons.push('dangerous_command'); // 21
  if (ctx.unattended && !marked && sensitiveClass(classes)) {
    const opaque = a.line?.opaque === true;
    // §5.10: on a target without an active sandbox an `applies_unattended` rule applies only
    // once the target is acknowledged.
    const acknowledged = sandboxApplies(call, ctx) || ctx.sandbox.acknowledged !== false;
    const exempt =
      acknowledged &&
      !isAction(call, classes) &&
      !has(classes, 'spend') &&
      !opaque &&
      matchingAllowRule(call, a, ctx, true) !== null;
    if (!exempt) reasons.push('unattended_sensitive'); // 22
  }
  // The mark has checked every URL of a message already.
  if (tainted && !marked && call.urls.some((url) => !ctx.urlFree(url)))
    reasons.push('tainted_new_url'); // 23
  if (call.grantBorrowed) reasons.push('grant_borrowed'); // 24
  if (call.externalRead) reasons.push('external_read');
  return { reasons, ruleId: askRule?.id ?? null };
}

function offer(
  call: CallFacts,
  a: Analysis,
  ctx: PolicyContext,
  reasons: ReasonCode[],
  agentId: Id<'agt'> | null,
  dynamicClasses: boolean,
): { alwaysOffered: boolean; proposedRule: RuleFields | null } {
  const none = { alwaysOffered: false, proposedRule: null };
  if (ctx.unattended || (call.git && a.classes.some((c) => c !== 'read'))) return none;
  const proposed = proposeRule(
    call,
    a,
    reasons,
    agentId,
    dynamicClasses,
    uncoveredSensitive(a, ctx),
  );
  if (!proposed) return none;
  if (isPathRule(proposed.matcher) && pathTooBroad(proposed.matcher, ctx.matchEnv)) return none;
  return { alwaysOffered: true, proposedRule: proposed };
}

export interface EvaluateOptions {
  agentId: Id<'agt'> | null;
  /** The tool's classes depend on its arguments (no `tool` rule can be proposed). */
  dynamicClasses: boolean;
}

export function evaluate(
  call: CallFacts,
  ctx: PolicyContext,
  options: EvaluateOptions,
): Evaluation {
  const a = analyse(call, ctx);
  const marked = call.preauthorisedSend && has(a.classes, 'send');
  const denied = denyStep(call, a, ctx);
  if (denied) return result('deny', [denied], a);
  const { reasons: found, ruleId } = askSteps(call, a, ctx, marked);
  const granted = call.computer?.granted === true && !call.computer.askAlways && !ctx.unattended;
  const reasons = granted ? found.filter((reason) => reason !== NEW_ADDRESS) : found;
  const sessionOffered =
    call.computer?.grantOffered === true && !call.computer.askAlways && !ctx.unattended;
  if (reasons.length > 0) {
    const afterTaint = ruledCommand(a) && reasons.every((r) => r === 'tainted_sensitive');
    const offered =
      afterTaint || reasons.every((r) => OFFERED.has(r))
        ? offer(call, a, ctx, reasons, options.agentId, options.dynamicClasses)
        : { alwaysOffered: false, proposedRule: null };
    return result('ask', reasons, a, {
      ruleId,
      ...offered,
      sessionOffered: sessionOffered && reasons.every((reason) => reason === NEW_ADDRESS),
    });
  }
  // Facts rebuilt from redacted or truncated args never allow without an answer (round 2 N1).
  if (call.inexact) return result('ask', [`mode_${ctx.mode}`], a);
  if (isAction(call, a.classes)) {
    if (granted) return result('allow', ['session_grant'], a);
    if (call.computer?.askAlways) return result('ask', ['computer_action'], a);
    return result('ask', ['first_use'], a, { sessionOffered });
  }
  if (marked) return result('allow', ['preauthorised_send'], a); // 10a → 27
  const allowRule = matchingAllowRule(call, a, ctx);
  if (allowRule) return result('allow', ['rule_allow'], a, { ruleId: allowRule.id }); // 25
  const free = fullAccess(call, ctx);
  if (a.line?.opaque && !free) {
    const reasons: ReasonCode[] = [`mode_${ctx.mode}`];
    return result(
      'ask',
      reasons,
      a,
      offer(call, a, ctx, reasons, options.agentId, options.dynamicClasses),
    );
  }
  const first = FIRST_USE.some(
    (cls) => has(a.classes, cls) && !ctx.firstUseRecorded(call.toolName, cls),
  );
  if (first && !free) {
    return result(
      'ask',
      ['first_use'],
      a,
      offer(call, a, ctx, ['first_use'], options.agentId, options.dynamicClasses),
    ); // 26
  }
  const base = baseOutcome(a.classes, location(a, ctx), ctx.mode); // 27
  if (base === 'allow') return result('allow', [`mode_${ctx.mode}`], a);
  return result(
    'ask',
    [`mode_${ctx.mode}`],
    a,
    offer(call, a, ctx, [`mode_${ctx.mode}`], options.agentId, options.dynamicClasses),
  );
}
