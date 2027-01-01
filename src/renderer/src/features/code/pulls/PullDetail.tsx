import type { ReactNode } from 'react';
import type { PullRequestView as PullRequest } from '@/services/code';
import { ChecksTab } from './ChecksTab';
import { ConversationTab } from './ConversationTab';
import { FilesTab } from './FilesTab';
import { PullHeader } from './PullHeader';

import type { Project } from '@/services/code';
import type { PagedQueryResult } from '@/services';
export interface PullDetailProps {
  repo: Project;
  timeline: PagedQueryResult<unknown>;
  pr: PullRequest;
  tab: string;
  tabs: ReactNode;
  userName: string;
}

/** Header, section tabs and the selected section of a pull request. */
export function PullDetail({ pr, repo, timeline, tab, tabs, userName }: PullDetailProps) {
  const files = tab === 'files';
  const content =
    tab === 'files' ? (
      <FilesTab pr={pr} timeline={timeline} userName={userName} />
    ) : tab === 'checks' ? (
      <ChecksTab pr={pr} host={repo.host} />
    ) : (
      <ConversationTab pr={pr} timeline={timeline} userName={userName} />
    );
  const head = (
    <>
      <PullHeader pr={pr} repo={repo} />
      <div className="flex h-10 shrink-0 items-end border-b border-line px-6">{tabs}</div>
    </>
  );
  if (files) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {head}
        {content}
      </div>
    );
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      {head}
      <div key={tab} className="animate-fade-up">
        {content}
      </div>
    </div>
  );
}
