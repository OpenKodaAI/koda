import type { ToolClass } from '@koda/contracts/entities/tool';
import type { Analysis } from './analyse';
import type { CallFacts, PolicyContext } from './types';

/** What the steps of L09 §5.2 ask about a call, more than once. */

export const SENSITIVE = new Set<ToolClass>([
  'execute',
  'send',
  'spend',
  'delete',
  'publish',
  'computer',
]);

export const has = (classes: readonly ToolClass[], cls: ToolClass) => classes.includes(cls);

export const sensitiveClass = (classes: readonly ToolClass[]) =>
  classes.some((c) => SENSITIVE.has(c)) || (has(classes, 'write') && has(classes, 'network'));

/** An action of a page or a screen. No rule and no first use of the tool decides it (L23 §5.5). */
export const isAction = (call: CallFacts, classes: readonly ToolClass[]) =>
  call.computer !== undefined && classes.includes('computer');

/**
 * A person is there and chose Full access for this work, and no cap lowered it: an unattended run,
 * a guest and a run from another device never get here (§5.1). Untrusted content does not change
 * what they chose, and neither does the first time (R5841). Actions of a page or a screen keep
 * their own rules (L23 §5.5).
 */
export const fullAccess = (call: CallFacts, ctx: PolicyContext) =>
  ctx.mode === 'full-access' && !ctx.unattended && call.computer === undefined;

/**
 * A command that a rule of the person can name. Such a rule holds after the session read something
 * untrusted too, or "Always allow" would end with the first output of a command (R5843).
 */
const RULED = new Set<ToolClass>(['execute', 'read', 'write', 'network']);
export const ruledCommand = (a: Analysis) =>
  a.line !== null &&
  (!a.line.opaque || a.line.exactArgv !== undefined) &&
  a.classes.every((cls) => RULED.has(cls));
