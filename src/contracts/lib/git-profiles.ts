import type { GitHost, GitProfile, GitProvider, ID, Repo } from '../views';

/** Fields a person fills in for a profile; the store adds the id and the default flag. */
export type GitProfileInput = Omit<GitProfile, 'id' | 'isDefault'>;

export function defaultProfile(profiles: GitProfile[]): GitProfile | undefined {
  return profiles.find((profile) => profile.isDefault) ?? profiles[0];
}

export interface RepoProfile {
  profile: GitProfile | undefined;
  /** True when the project has no profile of its own and follows the default. */
  inherited: boolean;
}

/**
 * The profile a project works under: its own choice when it still exists, else the default. A
 * default of another service does not apply to a project on `host`, which then has no profile.
 */
export function resolveRepoProfile(
  profiles: GitProfile[],
  assigned: ID | null | undefined,
  host: GitHost = 'local',
): RepoProfile {
  const own = assigned ? profiles.find((profile) => profile.id === assigned) : undefined;
  if (own) return { profile: own, inherited: false };
  const fallback = defaultProfile(profiles);
  const usable = fallback && isCompatible(fallback.provider, host);
  return { profile: usable ? fallback : undefined, inherited: true };
}

/**
 * Whether a profile can push to a repository on `host`: the same service, or a local-only
 * identity (commits only) on any host. Local repositories accept every profile.
 */
export function isCompatible(provider: GitProvider, host: GitHost): boolean {
  return host === 'local' || provider === 'local' || provider === host;
}

/** Profiles for a repository's picker: usable ones first, then the rest; each group keeps its order. */
export function profilesForHost(profiles: GitProfile[], host: GitHost): GitProfile[] {
  return [
    ...profiles.filter((profile) => isCompatible(profile.provider, host)),
    ...profiles.filter((profile) => !isCompatible(profile.provider, host)),
  ];
}

/** How many projects work under each profile, counting the ones that follow the default. */
export function profileUsage(
  profiles: GitProfile[],
  repos: Pick<Repo, 'id' | 'host'>[],
  byRepo: Record<ID, ID | null | undefined>,
): Record<ID, number> {
  const usage: Record<ID, number> = Object.fromEntries(profiles.map((profile) => [profile.id, 0]));
  for (const repo of repos) {
    const { profile } = resolveRepoProfile(profiles, byRepo[repo.id], repo.host);
    if (profile) usage[profile.id] = (usage[profile.id] ?? 0) + 1;
  }
  return usage;
}

export type GitProfileIssue = 'label' | 'label-taken' | 'name' | 'email' | 'account' | 'key';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** What is wrong with a profile being edited; empty when it can be saved. */
export function validateProfile(
  input: GitProfileInput,
  others: Pick<GitProfile, 'label'>[] = [],
): GitProfileIssue[] {
  const issues: GitProfileIssue[] = [];
  const label = input.label.trim();
  if (!label) issues.push('label');
  else if (others.some((other) => other.label.trim().toLowerCase() === label.toLowerCase())) {
    issues.push('label-taken');
  }
  if (!input.authorName.trim()) issues.push('name');
  if (!EMAIL.test(input.authorEmail.trim())) issues.push('email');
  if (input.provider !== 'local' && !input.accountId) issues.push('account');
  if (input.signing.kind !== 'none' && !input.signing.key?.trim()) issues.push('key');
  return issues;
}

/** `Maya Costa <maya@acme.dev>` — the identity as Git writes it. */
export function authorLine(profile: Pick<GitProfile, 'authorName' | 'authorEmail'>): string {
  return `${profile.authorName} <${profile.authorEmail}>`;
}
