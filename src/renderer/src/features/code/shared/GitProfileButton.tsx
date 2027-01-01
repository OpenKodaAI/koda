import { ChevronDown, UserRoundPlus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import type { Repo } from '@/domain';
import { useRepoGitProfile } from '@/services/code';
import { GitProfileMenu } from './GitProfileMenu';
import { GitProviderMark } from '@/design-system/brands';

export interface GitProfileButtonProps {
  repo: Repo;
}

const quiet =
  'inline-flex h-control-md min-w-0 items-center gap-1.5 rounded-md px-2 text-sm text-fg-secondary transition-colors duration-(--duration-fast) hover:bg-hover hover:text-fg';

/** Header control showing who agents work as in this project; opens the profile picker. */
export function GitProfileButton({ repo }: GitProfileButtonProps) {
  const { t } = useTranslation('code');
  const navigate = useNavigate();
  const { profile, inherited, empty, status, refetch } = useRepoGitProfile(repo);
  if (status === 'error')
    return (
      <button type="button" className={quiet} onClick={() => void refetch()}>
        {t('common:actions.retry')}
      </button>
    );
  if (status !== 'ready')
    return (
      <span className="text-xs text-fg-muted">
        {status === 'unavailable' ? t('common:coming_soon') : '…'}
      </span>
    );

  if (empty) {
    return (
      <button type="button" className={quiet} onClick={() => navigate('/settings/git')}>
        <UserRoundPlus aria-hidden strokeWidth={1.75} className="size-3.5 shrink-0" />
        <span className="truncate">{t('profile.add')}</span>
      </button>
    );
  }

  const label = profile?.label ?? t('profile.none');
  const followsDefault = profile && inherited;
  return (
    <GitProfileMenu
      repo={repo}
      trigger={
        <button
          type="button"
          aria-label={t('profile.changeLabel', {
            current: followsDefault ? `${label} ${t('profile.default')}` : label,
          })}
          className={quiet}
        >
          {profile ? (
            <GitProviderMark provider={profile.provider} className="shrink-0 text-fg-muted" />
          ) : (
            <UserRoundPlus aria-hidden strokeWidth={1.75} className="size-3.5 shrink-0" />
          )}
          <span className="max-w-24 truncate @4xl/code:max-w-40">{label}</span>
          {followsDefault ? (
            <>
              {' '}
              <span className="sr-only text-xs text-fg-muted @4xl/code:not-sr-only">
                {t('profile.default')}
              </span>
            </>
          ) : null}
          <ChevronDown aria-hidden strokeWidth={1.75} className="size-3.5 shrink-0 text-fg-muted" />
        </button>
      }
    />
  );
}
