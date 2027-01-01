import type { ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { directChatRoute } from '@/services';

export interface MentionChipProps {
  agentId: string;
  children: ReactNode;
}

/** A mention: quietly highlighted text that opens the agent's direct chat. */
export function MentionChip({ agentId, children }: MentionChipProps) {
  const navigate = useNavigate();
  const open = async () => {
    const route = await directChatRoute(agentId);
    if (route) void navigate(route);
  };
  return (
    <button
      type="button"
      onClick={() => void open()}
      className="inline rounded-xs bg-info-soft px-0.5 font-medium text-info outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring"
    >
      {children}
    </button>
  );
}
