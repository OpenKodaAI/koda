import { ChevronsUpDown, UserRoundPlus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import type { Repo } from '@/domain';
import { useRepoGitProfile } from '@/services/code';
import { GitProfileMenu } from '../shared/GitProfileMenu';
import { GitProviderMark } from '@/design-system/brands';

export interface CommitIdentityProps {
  repo: Repo;
}

const row =
  'flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs text-fg-secondary transition-colors duration-(--duration-fast) hover:bg-hover hover:text-fg';

/** "Committing as …" above the commit button; opens the project's Git profile picker. */
export function CommitIdentity({ repo }: CommitIdentityProps) {
  const { t } = useTranslation('code');
  const navigate = useNavigate();
  const { profile, empty, status, refetch } = useRepoGitProfile(repo);
  if (status === 'error')
    return (
      <button type="button" className={row} onClick={() => void refetch()}>
        {t('common:actions.retry')}
      </button>
    );
  if (status !== 'ready')
    return <span className={row}>{status === 'unavailable' ? t('common:coming_soon') : '…'}</span>;

  if (empty) {
    return (
      <button type="button" className={row} onClick={() => navigate('/settings/git')}>
        <UserRoundPlus aria-hidden strokeWidth={1.75} className="size-3.5 shrink-0" />
        <span className="truncate">{t('profile.add')}</span>
      </button>
    );
  }

  if (!profile) {
    return (
      <GitProfileMenu
        repo={repo}
        side="top"
        align="start"
        trigger={
          <button
            type="button"
            aria-label={t('profile.changeLabel', { current: t('profile.repositoryIdentity') })}
            className={row}
          >
            <UserRoundPlus aria-hidden strokeWidth={1.75} className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{t('profile.repositoryIdentity')}</span>
            <ChevronsUpDown
              aria-hidden
              strokeWidth={1.75}
              className="size-3.5 shrink-0 text-fg-muted"
            />
          </button>
        }
      />
    );
  }

  return (
    <GitProfileMenu
      repo={repo}
      side="top"
      align="start"
      trigger={
        <button
          type="button"
          aria-label={t('profile.changeLabel', {
            current: [
              t('profile.committingAs', { name: profile.authorName }),
              `<${profile.authorEmail}>`,
              profile.signing.kind !== 'none' ? `· ${t('profile.signed')}` : null,
            ]
              .filter(Boolean)
              .join(' '),
          })}
          className={row}
        >
          <GitProviderMark provider={profile.provider} className="shrink-0 text-fg-muted" />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate">
              {t('profile.committingAs', { name: profile.authorName })}
            </span>
            <span className="flex min-w-0 items-center gap-1 text-fg-muted">
              <span className="truncate">&lt;{profile.authorEmail}&gt;</span>
              {profile.signing.kind !== 'none' ? (
                <span className="shrink-0">· {t('profile.signed')}</span>
              ) : null}
            </span>
          </span>
          <ChevronsUpDown
            aria-hidden
            strokeWidth={1.75}
            className="size-3.5 shrink-0 text-fg-muted"
          />
        </button>
      }
    />
  );
}
