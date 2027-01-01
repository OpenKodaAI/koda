import { legacyEntityId } from '@/services';
import { useBlobUrl } from '@/services/use-blob-url';
import type { ReviewComment } from '@/domain';
import { Avatar } from '@/design-system/primitives';
import { AgentAvatar } from '@/design-system/mascots';
import { useAgents } from '../hooks/use-agents';
import { useProfileFaces } from '../hooks/use-profile-faces';

export interface AuthorAvatarProps {
  author: ReviewComment['author'] | { name: string; kind: 'human' | 'agent'; agentId?: string };
  size?: 'xs' | 'sm' | 'md';
  className?: string;
}

// Person avatars one step up, so they match a mascot of the same named size (24 · 32 next to 24 · 34).
const humanSize = { xs: 'xs', sm: 'md', md: 'lg' } as const;

/** An agent's mascot or a person's picture (or initials), sized for rows and comments. */
export function AuthorAvatar({ author, size = 'sm', className }: AuthorAvatarProps) {
  const { byId, byName } = useAgents();
  const faces = useProfileFaces();
  const agent =
    (author.agentId ? byId.get(legacyEntityId(author.agentId)) : undefined) ??
    byName.get(author.name.toLowerCase());
  const face = faces.get(author.name.toLowerCase());
  const avatar = useBlobUrl(agent ? undefined : face?.avatarUrl);
  if (agent) {
    return (
      <AgentAvatar
        agent={agent}
        size={size}
        showStatus={false}
        animated={false}
        className={className}
      />
    );
  }
  // A login of one of the user's Git profiles (a pull request opened from Changes) shows that
  // account's picture, with the person's initials rather than the login's.
  return (
    <Avatar
      name={face?.name ?? author.name}
      src={avatar.url}
      size={humanSize[size]}
      className={className}
    />
  );
}
