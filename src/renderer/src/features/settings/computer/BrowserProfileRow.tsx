import { useTranslation } from 'react-i18next';
import { Button, Timestamp } from '@/design-system/primitives';
import { useAgentName } from '@/features/computer';
import { useAgentViews, type BrowserProfile, type ComputerSession } from '@/services';
import { formatBytes } from '@/shared/lib/format';

/** The name of a named profile, or what the other two kinds are. */
export function useProfileName({ kind, name, agentId }: BrowserProfile): string {
  const { t } = useTranslation('settings');
  const agent = useAgentViews().data?.find(({ coreId }) => coreId === agentId)?.name;
  if (kind === 'named' && name) return name;
  if (kind === 'shared') return t('computer.profile.shared');
  return agent ? t('computer.profile.ownOf', { agent }) : t('computer.profile.ownOfUnknown');
}

/** Null when Koda did not measure it: zero would be a claim. */
function useSize({ missing, sizeBytes, lastUsedAt }: BrowserProfile): string {
  const { t, i18n } = useTranslation('settings');
  if (missing) return t('computer.profile.missing');
  if (sizeBytes > 0) return formatBytes(sizeBytes, i18n.language);
  return t(lastUsedAt ? 'computer.profile.sizeUnknown' : 'computer.profile.unused');
}

/** One profile. What a browser has open cannot be cleared or deleted, and the row says whose it is. */
export function BrowserProfileRow({
  profile,
  usedBy,
  onRename,
  onClear,
  onDelete,
}: {
  profile: BrowserProfile;
  usedBy: ComputerSession[];
  onRename: () => void;
  onClear: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation('settings');
  const name = useProfileName(profile);
  const size = useSize(profile);
  const busy = profile.inUse || usedBy.length > 0;
  const named = profile.kind === 'named';
  return (
    <li data-browser-profile={profile.id} className="@container py-3" aria-label={name}>
      <div className="flex flex-col items-start gap-2 @md:flex-row @md:items-center @md:gap-6">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-sm wrap-anywhere text-fg">{name}</span>
          <p className="text-xs text-fg-muted">
            {t(`computer.engine.${profile.engine}`)} · {size}
            {profile.lastUsedAt ? (
              <>
                {' '}
                · {t('computer.profile.lastUsed')} <Timestamp date={profile.lastUsedAt} />
              </>
            ) : null}
          </p>
          {profile.kind === 'shared' ? (
            <p className="text-xs text-fg-secondary">{t('computer.profile.sharedNote')}</p>
          ) : null}
          {busy ? <InUse sessions={usedBy} /> : null}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1">
          {named ? (
            <Button
              size="sm"
              variant="ghost"
              aria-label={t('computer.profile.renameOf', { name })}
              onClick={onRename}
            >
              {t('computer.profile.rename')}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            aria-label={t('computer.profile.clearOf', { name })}
            onClick={onClear}
          >
            {t('computer.profile.clear')}
          </Button>
          {named ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              aria-label={t('computer.profile.deleteOf', { name })}
              onClick={onDelete}
            >
              {t('computer.profile.delete')}
            </Button>
          ) : null}
        </div>
      </div>
    </li>
  );
}

function InUse({ sessions }: { sessions: ComputerSession[] }) {
  const { t } = useTranslation('settings');
  const agents = [...new Set(sessions.map(({ agentId }) => agentId))];
  if (agents.length === 0)
    return <p className="text-xs text-warning">{t('computer.profile.inUse')}</p>;
  return agents.map((agentId) => <InUseBy key={agentId} agentId={agentId} />);
}

function InUseBy({ agentId }: { agentId: string }) {
  const { t } = useTranslation('settings');
  return (
    <p className="text-xs text-warning">
      {t('computer.profile.inUseBy', { agent: useAgentName(agentId) })}
    </p>
  );
}
