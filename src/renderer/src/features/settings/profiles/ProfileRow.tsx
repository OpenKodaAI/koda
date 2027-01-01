import { TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link as RouterLink } from 'react-router';
import { Link } from '@/design-system/primitives';
import { integrationHref } from '@/features/integrations';
import { cn } from '@/shared/lib/cn';
import type { ProfileRowView } from '../lib/git-profile-view';
import { ProfileRowMenu } from './ProfileRowMenu';
import { GitProviderMark } from '@/design-system/brands';

export interface ProfileRowProps {
  row: ProfileRowView;
  onEdit: () => void;
  onMakeDefault: () => void;
  onDuplicate: () => void;
  onRemove: () => void;
}

/**
 * One Git profile: service logo, label (and "Default"), the author line, account handle and
 * signing, and how many projects use it. The row opens the editor; `⋯` holds the other actions.
 */
export function ProfileRow({ row, onEdit, onMakeDefault, onDuplicate, onRemove }: ProfileRowProps) {
  const { t } = useTranslation('settings');
  const { profile, handle, projects, problem } = row;
  const service = t(`profiles.services.${profile.provider}`);
  const details = [
    profile.provider === 'local' ? t('profiles.localOnly') : handle,
    profile.signing.kind === 'none'
      ? undefined
      : t('profiles.signed', { kind: t(`profiles.signingKinds.${profile.signing.kind}`) }),
  ].filter(Boolean);

  return (
    <div className="group relative isolate flex items-start gap-3 py-3" data-profile={profile.id}>
      <span className="flex h-5 shrink-0 items-center text-fg">
        <GitProviderMark provider={profile.provider} label={service} size={16} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <button
          type="button"
          onClick={onEdit}
          className={cn(
            'flex w-full min-w-0 items-start gap-3 text-left outline-none',
            // The hover and focus ring cover the whole row, behind its content.
            'before:absolute before:-inset-x-2 before:inset-y-1 before:-z-10 before:rounded-md',
            'before:transition-colors before:duration-(--duration-fast) before:ease-out',
            'group-hover:before:bg-hover focus-visible:before:outline-2 focus-visible:before:outline-ring',
          )}
        >
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 items-baseline gap-2">
              <span className="truncate text-sm text-fg">{profile.label}</span>
              {profile.isDefault ? (
                <span className="shrink-0 text-xs text-fg-muted">{t('profiles.default')}</span>
              ) : null}
            </span>
            <span className="text-xs break-words text-fg-muted">
              {profile.authorName} <span className="font-mono">&lt;{profile.authorEmail}&gt;</span>
              {details.map((item) => (
                <span key={item}> · {item}</span>
              ))}
            </span>
          </span>
          <span className="shrink-0 pt-0.5 text-xs text-fg-muted tabular">
            {t('profiles.projects', { count: projects })}
          </span>
        </button>
        {problem ? (
          <p className="flex items-center gap-1.5 text-xs text-fg-secondary">
            <TriangleAlert
              aria-hidden
              strokeWidth={1.75}
              className="size-3.5 shrink-0 text-warning"
            />
            <span>{t(`profiles.problem.${problem}`, { service })}</span>
            <Link asChild className="relative z-10">
              <RouterLink
                to={
                  profile.integrationId
                    ? integrationHref(profile.integrationId, profile.accountId)
                    : '/integrations'
                }
              >
                {t('profiles.signInAgain')}
              </RouterLink>
            </Link>
          </p>
        ) : null}
      </div>
      <div className="relative z-10 -my-0.5 shrink-0">
        <ProfileRowMenu
          profile={profile}
          onMakeDefault={onMakeDefault}
          onDuplicate={onDuplicate}
          onRemove={onRemove}
        />
      </div>
    </div>
  );
}
