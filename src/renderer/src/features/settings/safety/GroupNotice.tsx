import type { ReactNode } from 'react';
import { MascotLoader } from '@/design-system/mascots';
import { ComingSoon } from '@/design-system/primitives';
import { QueryNotice } from '../components/QueryNotice';

export interface GroupNoticeProps {
  query: Parameters<typeof QueryNotice>[0]['query'];
  children: ReactNode;
}

/** The content of a group once its data is there; until then, what is going on. */
export function GroupNotice({ query, children }: GroupNoticeProps) {
  if (query.status === 'ready') return children;
  if (query.status === 'loading') return <MascotLoader variant="inline" className="py-3" />;
  if (query.status === 'unavailable') return <ComingSoon />;
  return (
    <div className="py-3">
      <QueryNotice query={query} />
    </div>
  );
}
