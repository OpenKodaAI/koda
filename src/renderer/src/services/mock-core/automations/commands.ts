import type { AutomationDraft, AutomationPatch } from '@koda/contracts/entities/automations';
import { KodaError } from '@koda/contracts/errors';
import { fail } from '../kernel';
import { dropRulesOf } from '../handlers/rules';
import type { MockContext } from '../handlers/types';
import { assertPrecheck, assertRoom, fieldsFrom } from './draft';
import { enable, unconfirmed } from './enable';
import { cancel } from './runs';
import { TERMINAL, type StoredAutomation } from './state';

/** Creating, editing, copying and deleting definitions (L18 §3.2, §4.1). */

const DEFAULTS = { maxRunSeconds: 600, maxRunsPerHour: 20, skipIfUnchanged: false } as const;

const text = (ctx: MockContext) => ctx.kernel.newId('sec').slice(4).toLowerCase();
export const newSecret = (ctx: MockContext) => `whsec_${text(ctx)}`;
const hook = (ctx: MockContext) => ({ token: text(ctx), secret: newSecret(ctx) });
const NO_HOOK = { token: null, secret: null };

export function create(
  ctx: MockContext,
  owner: StoredAutomation['owner'],
  draft: AutomationDraft,
): StoredAutomation {
  const { trigger, ...fields } = fieldsFrom(ctx, owner, draft);
  assertRoom(ctx, owner, draft.agentId);
  if (!trigger) fail('rpc.invalid_input', 'trigger');
  const at = ctx.kernel.iso();
  const enabled = draft.enabled !== false;
  const row: StoredAutomation = {
    id: ctx.kernel.newId(owner === 'workspace' ? 'aut' : 'rtn'),
    owner,
    ...DEFAULTS,
    name: draft.name,
    description: '',
    agentId: draft.agentId,
    prompt: draft.prompt,
    destination: { kind: owner === 'agent' ? 'conversation' : 'inbox', label: '' },
    ...fields,
    trigger,
    enabled,
    ...(enabled ? {} : { pausedReason: 'user' as const }),
    author: 'user',
    createdAt: at,
    updatedAt: at,
    ...(trigger.kind === 'webhook' ? hook(ctx) : NO_HOOK),
    runs: [],
  };
  ctx.state.automations.put(row);
  return row;
}

/** Whether this edit makes the text of an agent the person's own (R4321). */
function confirms(row: StoredAutomation, patch: AutomationPatch): boolean {
  if (row.author !== 'agent') return false;
  if (patch.confirmAuthor !== undefined) return patch.confirmAuthor;
  const kind = patch.trigger?.kind ?? row.trigger.kind;
  return kind === 'schedule' && patch.prompt !== undefined && patch.prompt !== row.prompt;
}

export function update(ctx: MockContext, row: StoredAutomation, patch: AutomationPatch): void {
  const fields = fieldsFrom(ctx, row.owner, patch, row);
  const trigger = fields.trigger ?? row.trigger;
  const confirmed = confirms(row, patch);
  const author = confirmed ? 'user' : row.author;
  const listens = trigger.kind === 'webhook' && author === 'user';
  const moves = fields.agentId !== undefined && fields.agentId !== row.agentId;
  ctx.state.automations.edit(row, {
    ...fields,
    author,
    ...(confirmed ? { authorRunId: undefined } : {}),
    ...(moves ? { conversationId: undefined } : {}),
    ...(trigger.kind !== 'webhook' ? NO_HOOK : {}),
    ...(listens && (row.token === null || (confirmed && row.secret === null)) ? hook(ctx) : {}),
  });
  ctx.state.installs.follow(row, true);
  if (!confirmed || row.pausedReason !== 'needs-confirmation') return;
  // The edit is saved. Only turning it on was refused.
  const refused = enable(ctx, row);
  if (refused) throw new KodaError(refused);
}

export function setEnabled(ctx: MockContext, row: StoredAutomation, on: boolean): void {
  if (!on) {
    // A stronger reason stays: turning it off twice must not hide what has to be fixed.
    if (row.enabled) ctx.state.automations.pause(row, 'user');
    ctx.state.installs.follow(row);
    return;
  }
  const refused = enable(ctx, row);
  if (refused) throw new KodaError(refused);
  ctx.state.installs.follow(row);
}

export function duplicate(ctx: MockContext, row: StoredAutomation, name: string) {
  assertRoom(ctx, row.owner, row.agentId);
  const at = ctx.kernel.iso();
  const {
    conversationId: _conversation,
    install: _install,
    installId: _installId,
    ...source
  } = structuredClone(row);
  const copy: StoredAutomation = {
    ...source,
    id: ctx.kernel.newId(row.owner === 'workspace' ? 'aut' : 'rtn'),
    name,
    enabled: false,
    pausedReason: row.pausedReason === 'import' ? 'import' : 'user',
    runs: [],
    createdAt: at,
    updatedAt: at,
    ...(row.trigger.kind === 'webhook' && !unconfirmed(row) ? hook(ctx) : NO_HOOK),
  };
  ctx.state.automations.put(copy);
  return copy;
}

export function remove(ctx: MockContext, row: StoredAutomation): void {
  for (const run of row.runs) if (!TERMINAL.has(run.status)) cancel(ctx, run.id);
  ctx.state.automations.remove(row.id);
  dropRulesOf(ctx, row.id);
}

export function setPrecheck(
  ctx: MockContext,
  row: StoredAutomation,
  precheck: StoredAutomation['precheck'],
): void {
  assertPrecheck({ skipIfUnchanged: row.skipIfUnchanged, precheck });
  ctx.state.automations.edit(row, { precheck });
}
