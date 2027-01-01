import type { Landing, OnboardingStatus } from '@koda/contracts/entities/profile';
import { isId } from '@koda/contracts/ids';
import { KodaError, toIso } from '../kernel';
import type { CommandResult } from '../db';
import type { SettingsContext } from './context';
import { readValue, storedValue } from './values';
import { notifyChange } from './writes';

/**
 * First run (L26 §4.1, §5.9): `firstRun` while `onboarding.completedAt` is unset; completing it
 * writes the two policy-`S` keys and returns the landing. A repeat answers the landing of the
 * stored outcome and changes nothing.
 */

const LANDING_ROUTES = {
  inbox: '/inbox',
  chat: '/chat',
  tasks: '/tasks',
  agents: '/agents',
} as const;

function completedAt(ctx: SettingsContext): number | null {
  const value = storedValue(
    'onboarding.completedAt',
    ctx.store.workspace('onboarding.completedAt'),
  );
  return typeof value === 'number' ? value : null;
}

export function onboardingStatus(ctx: SettingsContext): OnboardingStatus {
  const at = completedAt(ctx);
  if (at === null) return { firstRun: true };
  const skipped = storedValue('onboarding.skipped', ctx.store.workspace('onboarding.skipped'));
  return { firstRun: false, completedAt: toIso(at), skipped: skipped === true };
}

/**
 * Finished: the DM with the workspace lead, else with the first agent (created or reused by L06),
 * else `/agents`. Skipped: the local desktop's `landingPage` (`last` → `nav.lastRoute`, else
 * the inbox).
 */
async function landingFor(ctx: SettingsContext, skipped: boolean): Promise<Landing> {
  if (skipped) {
    const base = await ctx.base();
    const page = readValue(ctx.store, base, 'landingPage', 'local-desktop');
    if (page !== 'last') return { kind: 'route', path: LANDING_ROUTES[page] };
    const last = readValue(ctx.store, base, 'nav.lastRoute', 'local-desktop');
    return { kind: 'route', path: last ?? LANDING_ROUTES.inbox };
  }
  const agentId = (await ctx.agents.workspaceLead()) ?? (await ctx.agents.firstAgent());
  if (agentId === null) return { kind: 'route', path: LANDING_ROUTES.agents };
  const { id } = await ctx.conversations.openDm(agentId);
  if (!isId('cnv', id))
    throw new KodaError('core.internal', { detail: 'openDm returned a bad id' });
  return { kind: 'conversation', id };
}

export async function completeOnboarding(
  ctx: SettingsContext,
  input: { skipped: boolean },
): Promise<CommandResult<{ landing: Landing }>> {
  const status = onboardingStatus(ctx);
  if (!status.firstRun) {
    const landing = await landingFor(ctx, status.skipped === true);
    return { value: { landing }, changeSeq: ctx.feed.head() };
  }
  const landing = await landingFor(ctx, input.skipped);
  const now = ctx.clock.now();
  const changeSeq = ctx.db.write((tx) => {
    ctx.store.putWorkspace(tx, 'onboarding.completedAt', now, 'local-desktop');
    if (input.skipped) ctx.store.putWorkspace(tx, 'onboarding.skipped', true, 'local-desktop');
    else ctx.store.deleteWorkspace(tx, 'onboarding.skipped');
    const seq = ctx.feed.append(tx, [
      { topic: 'settings', entityId: 'onboarding.completedAt', op: 'upsert' },
      { topic: 'settings', entityId: 'onboarding.skipped', op: 'upsert' },
    ]);
    tx.afterCommit(() => {
      ctx.emit('onboarding.completed', { skipped: input.skipped });
      for (const key of ['onboarding.completedAt', 'onboarding.skipped'] as const) {
        notifyChange(ctx, { key, scope: 'workspace', principal: 'local-desktop' });
      }
    });
    return seq;
  });
  return { value: { landing }, changeSeq };
}
