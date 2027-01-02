import { ChevronRight, Folder, FolderGit2 } from 'lucide-react';
import type { Repo } from '@/domain';
import { GitProviderMark } from '@/design-system/brands';
import { Collapse } from '@/design-system/motion';
import { cn } from '@/shared/lib/cn';
import { useRowDrop } from '../hooks/use-drop';
import { useSidebarContext } from '../hooks/sidebar-context';
import { isUnder, useSidebarNav } from '../hooks/use-sidebar-nav';
import type { SidebarSectionState } from '../lib/sidebar-model';
import { useSidebarStore } from '../lib/sidebar-store';
import { useState } from 'react';
import {
  GitProfileSubmenu,
  ProjectDialogs,
  ProjectMenuItems,
  type ProjectDialog,
} from '@/features/code';
import { hasGit, projectName } from '@/services/code';
import { RowMenu } from './RowMenu';
import { SidebarRow } from './SidebarRow';
import { WorktreeRow } from './WorktreeRow';

export interface ProjectRowProps {
  repo: Repo;
  section: SidebarSectionState;
  index: number;
  isLast: boolean;
}

/** A project; expands to its worktrees and their sessions. */
export function ProjectRow({ repo, section, index, isLast }: ProjectRowProps) {
  const [dialog, open] = useState<ProjectDialog>();
  const { hosts } = useSidebarContext();
  const { go, pathname } = useSidebarNav();
  const drop = useRowDrop(section, index);
  const rowKey = `repo:${repo.id}`;
  const expanded = useSidebarStore((state) => Boolean(state.expanded[rowKey]));
  const toggleExpanded = useSidebarStore((state) => state.toggleExpanded);
  const href = `/code/${repo.id}`;
  const host = hosts.get(repo.hostId);
  const name = projectName(repo);
  const git = hasGit(repo);
  const Local = git ? FolderGit2 : Folder;
  const active = isUnder(pathname, href) && !pathname.startsWith(`${href}/changes/`);

  return (
    <>
      <SidebarRow
        dragKey={rowKey}
        active={active}
        className="h-row gap-1.5 pl-1.5"
        aria-expanded={expanded}
        onActivate={(event) => {
          if (active || !expanded) toggleExpanded(rowKey);
          if (!active) go(href, event);
        }}
        lineBefore={drop.lineBefore}
        lineAfter={isLast && drop.lineAfter}
        onDragOver={drop.onDragOver}
        onDrop={drop.onDrop}
        trailing={
          host ? (
            <span className="flex max-w-24 items-center gap-1.5 text-2xs text-fg-muted">
              <span
                aria-hidden
                className={cn(
                  'size-1.5 shrink-0 rounded-full',
                  host.status === 'online' ? 'bg-success-mark' : 'bg-fg-faint',
                )}
              />
              <span className="truncate">{host.name}</span>
            </span>
          ) : null
        }
        menu={
          <RowMenu
            rowKey={rowKey}
            itemRef={{ kind: 'repo', repoId: repo.id }}
            name={name}
            href={href}
            sectionId={section.id}
            leading={
              <>
                <ProjectMenuItems repo={repo} open={open} />
                {git ? <GitProfileSubmenu repo={repo} /> : null}
              </>
            }
          />
        }
        below={
          <Collapse open={expanded} className="flex flex-col gap-px pt-px">
            {repo.worktrees.map((worktree) => (
              <WorktreeRow
                key={worktree.id}
                worktree={worktree}
                folder={git ? undefined : repo.name}
              />
            ))}
          </Collapse>
        }
      >
        <ChevronRight
          strokeWidth={1.75}
          aria-hidden
          className={cn(
            'size-3.5 shrink-0 text-fg-muted transition-transform duration-(--duration-base) ease-out',
            expanded && 'rotate-90',
          )}
        />
        {repo.host === 'local' ? (
          <Local strokeWidth={1.75} className="size-3.5 shrink-0 text-fg-muted" />
        ) : (
          <GitProviderMark provider={repo.host} className="text-fg-muted" />
        )}
        <span className="truncate font-medium">
          {git ? <span className="text-fg-muted">{repo.owner}/</span> : null}
          {repo.name}
        </span>
      </SidebarRow>
      <ProjectDialogs repo={repo} dialog={dialog} onClose={() => open(undefined)} />
    </>
  );
}
