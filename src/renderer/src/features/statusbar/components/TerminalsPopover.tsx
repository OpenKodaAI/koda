import { useTranslation } from 'react-i18next';
import { StatusDot } from '@/design-system/primitives';
import { LOCAL_HOST, useHostName } from '@/features/hosts';
import { legacyEntityId, useQuery } from '@/services';
import { hasGit, useProjects } from '@/services/code';
import { ListState } from './ListState';
import { PopoverSection } from './PopoverSection';

/** The open terminals of every worktree with their folder, read when the popover opens. */
export function TerminalsPopover() {
  const { t } = useTranslation('statusbar');
  const query = useQuery('code.listTerminals', {});
  const nameOf = useHostName();
  const projects = useProjects().data ?? [];
  const names = new Map(
    projects.flatMap((repo) =>
      repo.worktrees.map((tree) => [tree.id, hasGit(repo) ? tree.name : repo.name] as const),
    ),
  );
  const rows = query.data?.filter((row) => row.state === 'running' || row.state === 'reattaching');

  return (
    <PopoverSection title={t('terminals.title')} className="flex flex-col gap-1">
      <ListState query={query} empty={rows?.length === 0 ? t('terminals.none') : undefined} />
      {rows?.map((terminal) => (
        <div key={terminal.id} className="flex items-center gap-2 py-1 text-xs">
          <StatusDot
            tone={terminal.state === 'running' ? 'success' : 'neutral'}
            label={terminal.state === 'running' ? t('terminals.running') : t('terminals.idle')}
          />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-fg">{terminal.title}</span>
            <span className="truncate font-mono text-2xs text-fg-muted">
              {terminal.hostId && terminal.hostId !== LOCAL_HOST
                ? `${nameOf(terminal.hostId)}:`
                : null}
              {terminal.cwd}
            </span>
          </span>
          <span className="max-w-24 shrink-0 truncate text-2xs text-fg-muted">
            {terminal.worktreeId ? names.get(legacyEntityId(terminal.worktreeId)) : null}
          </span>
        </div>
      ))}
    </PopoverSection>
  );
}
