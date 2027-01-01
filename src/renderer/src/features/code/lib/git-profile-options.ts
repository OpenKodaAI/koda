import type { GitHost, GitProfile, GitProvider, ID } from '@/domain';
import { isCompatible, profilesForHost, resolveRepoProfile } from '@/shared/git-profiles';

export interface GitProfileOption {
  profile: GitProfile;
  /** The profile the project works under now (its own pick, or the default it follows). */
  checked: boolean;
  /** Set when the profile's service cannot push to the project's host. */
  blocked?: { provider: GitProvider; host: GitHost };
}

export interface GitProfileChoice {
  options: GitProfileOption[];
  /** Id of the checked option, or '' when no profile applies to the project. */
  value: ID | '';
  /** True when the project follows the default instead of a pick of its own. */
  inherited: boolean;
}

/** The options of a project's Git profile picker: usable ones first, the current one checked. */
export function gitProfileChoice(
  profiles: GitProfile[],
  host: GitHost,
  assigned: ID | null,
): GitProfileChoice {
  const { profile: current, inherited } = resolveRepoProfile(profiles, assigned, host);
  const options = profilesForHost(profiles, host).map((profile) => ({
    profile,
    checked: profile.id === current?.id,
    ...(isCompatible(profile.provider, host)
      ? {}
      : { blocked: { provider: profile.provider, host } }),
  }));
  return { options, value: current?.id ?? '', inherited };
}
