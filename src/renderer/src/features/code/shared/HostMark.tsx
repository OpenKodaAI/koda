import { Folder, FolderGit2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { BrandIcon } from '@/design-system/brands';
import { StatusDot, Tooltip } from '@/design-system/primitives';
import { useQuery } from '@/services';
import { hasGit, type Project } from '@/services/code';

export interface HostMarkProps {
  repo: Pick<Project, 'host' | 'hostId' | 'defaultBranch' | 'git'>;
}

/**
 * The header's leading mark: the logo of the service the project lives on. The machine that runs
 * its worktrees is written out only when it is another computer, or when it does not answer.
 */
export function HostMark({ repo }: HostMarkProps) {
  const { t } = useTranslation('code');
  const hosts = useQuery('code.listHosts', {});
  const machine = hosts.data?.find((host) => host.id === repo.hostId);
  const away = machine && (machine.kind !== 'local' || machine.status !== 'online');
  const git = hasGit(repo);
  const service = git ? t(`header.host.${repo.host}`) : t('folder.label');
  const Local = git ? FolderGit2 : Folder;
  return (
    <Tooltip
      side="bottom"
      content={[
        service,
        git && t('header.defaultBranch', { branch: repo.defaultBranch }),
        machine && (git ? t('header.runsOn', { name: machine.name }) : machine.name),
      ]
        .filter(Boolean)
        .join(' · ')}
    >
      <span className="flex items-center gap-1.5">
        {repo.host === 'local' ? (
          <Local role="img" aria-label={service} strokeWidth={1.75} className="size-4" />
        ) : (
          <BrandIcon brand={repo.host} size={18} label={service} color />
        )}
        {away ? (
          <span className="flex items-center gap-1.5 rounded-full bg-hover px-2 py-0.5 text-xs text-fg-secondary max-md:hidden">
            <StatusDot
              tone={
                machine.status === 'online'
                  ? 'success'
                  : machine.status === 'connecting'
                    ? 'warning'
                    : 'neutral'
              }
              size={6}
            />
            {machine.name}
          </span>
        ) : null}
      </span>
    </Tooltip>
  );
}
