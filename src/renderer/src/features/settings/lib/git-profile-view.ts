import type { GitProfile, GitProvider, ID, Integration, IntegrationAccount, User } from '@/domain';
import type { GitProfileInput } from '@/shared/git-profiles';

/** Services a profile can belong to, in the order the dialog lists them. */
export const gitProviders: GitProvider[] = ['github', 'gitlab', 'bitbucket', 'local'];

/** The integration that holds a service's accounts (`github` → the GitHub integration). */
export function serviceIntegration(
  integrations: Integration[] | undefined,
  provider: GitProvider,
): Integration | undefined {
  if (provider === 'local') return undefined;
  return integrations?.find((item) => item.id === provider || item.brand === provider);
}

/** The signed-in accounts of a service, default first. Empty for local-only profiles. */
export function accountOptions(
  integrations: Integration[] | undefined,
  provider: GitProvider,
): IntegrationAccount[] {
  const accounts = serviceIntegration(integrations, provider)?.accounts ?? [];
  return [...accounts].sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
}

/** Why a profile's account cannot act right now, if it cannot. */
export type AccountProblem = 'expired' | 'error' | 'missing';

export interface ProfileRowView {
  profile: GitProfile;
  /** The connected account behind the profile, when it still exists. */
  account?: IntegrationAccount;
  /** `@handle` shown on the row: the profile's own, else the account's. */
  handle?: string;
  /** Projects that work under the profile, counting the ones that follow the default. */
  projects: number;
  problem?: AccountProblem;
}

/**
 * What each row of the Profiles list shows. While integrations are still loading
 * (`integrations` undefined) no account problem is reported.
 */
export function profileRows(
  profiles: Array<GitProfile & { accountState?: string }>,
  integrations: Integration[] | undefined,
  usage: Record<ID, number>,
): ProfileRowView[] {
  return profiles.map((profile) => {
    const projects = usage[profile.id] ?? 0;
    if (profile.provider === 'local') return { profile, handle: profile.handle, projects };
    const integration = integrations?.find(
      (item) => item.id === (profile.integrationId ?? profile.provider),
    );
    const account = integration?.accounts.find((item) => item.id === profile.accountId);
    let problem: AccountProblem | undefined;
    if (profile.accountState === 'expired' || profile.accountState === 'needs-sign-in')
      problem = 'expired';
    else if (profile.accountState === 'offline') problem = 'error';
    else if (profile.accountState === 'missing' || (integrations && !account)) problem = 'missing';
    else if (account && account.status !== 'connected') problem = account.status;
    return { profile, account, handle: profile.handle ?? account?.handle, projects, problem };
  });
}

/** Labels of the profiles that act through an account, for the integrations summary. */
export function profilesUsingAccount(
  profiles: GitProfile[],
  integrationId: ID,
  accountId: ID,
): string[] {
  return profiles
    .filter((profile) => profile.integrationId === integrationId && profile.accountId === accountId)
    .map((profile) => profile.label);
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The author email a new profile starts with: the account's when it is an email, else the user's. */
export function suggestedEmail(account: IntegrationAccount | undefined, user?: User): string {
  if (account && EMAIL.test(account.handle)) return account.handle;
  return user?.email ?? '';
}

/**
 * Points a draft at another service or account. The author email follows the account while it
 * still holds the previous suggestion (or is empty); an email the person typed is kept.
 */
export function withAccount(
  draft: GitProfileInput,
  provider: GitProvider,
  account: IntegrationAccount | undefined,
  previous: IntegrationAccount | undefined,
  user?: User,
): GitProfileInput {
  const email = draft.authorEmail.trim();
  const followEmail = !email || email === suggestedEmail(previous, user);
  const sameAccount = account?.id === draft.accountId && provider === draft.provider;
  return {
    ...draft,
    provider,
    integrationId: provider === 'local' ? undefined : provider,
    accountId: account?.id,
    handle: sameAccount
      ? draft.handle
      : account?.handle.startsWith('@')
        ? account.handle
        : undefined,
    authorName: draft.authorName.trim() ? draft.authorName : (user?.name ?? ''),
    authorEmail: followEmail ? suggestedEmail(account, user) : draft.authorEmail,
  };
}

/** A blank profile on the first service that has an account, prefilled from it and the user. */
export function newProfileDraft(
  integrations: Integration[] | undefined,
  user?: User,
): GitProfileInput {
  const provider =
    gitProviders.find((item) => item !== 'local' && accountOptions(integrations, item).length) ??
    'github';
  const blank: GitProfileInput = {
    label: '',
    provider,
    authorName: '',
    authorEmail: '',
    signing: { kind: 'none' },
  };
  return withAccount(blank, provider, accountOptions(integrations, provider)[0], undefined, user);
}

/** "Personal copy", "Personal copy 2"… — the first label not taken by another profile. */
export function copyLabel(label: string, taken: string[], word: string): string {
  const used = new Set(taken.map((item) => item.trim().toLowerCase()));
  const base = `${label} ${word}`;
  if (!used.has(base.toLowerCase())) return base;
  let n = 2;
  while (used.has(`${base} ${n}`.toLowerCase())) n += 1;
  return `${base} ${n}`;
}

/** The profile's fields without its id and default flag, for editing or duplicating. */
export function toInput(profile: GitProfile): GitProfileInput {
  const { id: _id, isDefault: _default, ...input } = profile;
  return input;
}

export interface RemovalPlan {
  /** Profiles that can take over; empty when it is the last one. */
  targets: GitProfile[];
  /** Asks where its projects go (it has some) or which profile becomes the default (it is it). */
  asks: 'none' | 'move' | 'default';
  /** The target picked at first: the default, or the first other profile. */
  preselected?: ID;
}

/** What removing a profile has to ask before it goes. */
export function removalPlan(
  profile: GitProfile,
  profiles: GitProfile[],
  projects: number,
): RemovalPlan {
  const targets = profiles.filter((item) => item.id !== profile.id);
  const preselected = (targets.find((item) => item.isDefault) ?? targets[0])?.id;
  if (!targets.length) return { targets, asks: 'none' };
  if (profile.isDefault) return { targets, asks: 'default', preselected };
  return { targets, asks: projects > 0 ? 'move' : 'none', preselected };
}

/**
 * The `moveTo` to hand the store. Moving projects to the default leaves them following it (no
 * own pick), so they keep following it if the default changes later.
 */
export function removeTarget(plan: RemovalPlan, choice: ID | undefined): ID | undefined {
  if (plan.asks === 'none' || !choice) return undefined;
  if (plan.asks === 'move' && plan.targets.find((item) => item.id === choice)?.isDefault) {
    return undefined;
  }
  return choice;
}
