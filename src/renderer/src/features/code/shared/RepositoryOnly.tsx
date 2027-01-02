import type { ReactNode } from 'react';
import { hasGit } from '@/services/code';
import { useRepo } from '../hooks/use-repo';
import { CodeFrame } from './CodeFrame';
import type { CodeTab } from './CodeTabs';

/** A page that asks the service of a repository. A folder without Git has none, so it is not asked. */
export function RepositoryOnly(props: { repoId: string; tab: CodeTab; children: ReactNode }) {
  const { repo } = useRepo(props.repoId);
  if (!repo || hasGit(repo)) return props.children;
  return (
    <CodeFrame repoId={props.repoId} tab={props.tab}>
      {null}
    </CodeFrame>
  );
}
