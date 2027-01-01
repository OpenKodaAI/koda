import { useMemo } from 'react';
import { useGitIntegrations } from '@/services/integrations';
import { useGitProfiles } from '@/services/code';
import { profileAccountFaces, type ProfileAccountFace } from '../lib/pull-author';

/** Faces of the user's Git profile accounts by lower-case login, for author avatars. */
export function useProfileFaces(): Map<string, ProfileAccountFace> {
  const { profiles } = useGitProfiles();
  const integrations = useGitIntegrations();
  return useMemo(
    () => profileAccountFaces(profiles, integrations.data),
    [profiles, integrations.data],
  );
}
