import { useGitProfiles } from '@/services/code';

/** Keep the shared query subscribed so account and profile changes reach every picker. */
export function GitProfilesLoader() {
  useGitProfiles();
  return null;
}
