import type { GitProfile, Integration } from '@/domain';

/** `@maya-acme` → `maya-acme`: how a host shows the login of a pull request's author. */
export const loginOf = (handle: string) => handle.trim().replace(/^@/, '');

/**
 * Who a pull request opened from the Changes panel is authored by: the login of the project's
 * Git profile account, or the user when the profile is local-only (or has no account).
 */
export function pullAuthorName(profile: GitProfile | undefined, userName: string): string {
  if (!profile || profile.provider === 'local' || !profile.handle) return userName;
  return loginOf(profile.handle) || userName;
}

/** What a person avatar shows for a login that belongs to one of the user's Git profiles. */
export interface ProfileAccountFace {
  /** Name the initials come from. */
  name: string;
  avatarUrl?: string;
}

/**
 * Logins of the user's Git profile accounts (lower case, without `@`) → the face to draw for
 * them: the connected account's picture, with the profile's author name for initials.
 */
export function profileAccountFaces(
  profiles: readonly GitProfile[],
  integrations: readonly Integration[] = [],
): Map<string, ProfileAccountFace> {
  const faces = new Map<string, ProfileAccountFace>();
  for (const profile of profiles) {
    if (profile.provider === 'local' || !profile.handle) continue;
    const account = integrations
      .find((integration) => integration.id === profile.integrationId)
      ?.accounts.find((item) => item.id === profile.accountId);
    faces.set(loginOf(profile.handle).toLowerCase(), {
      name: profile.authorName,
      avatarUrl: account?.avatarUrl,
    });
  }
  return faces;
}
