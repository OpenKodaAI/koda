import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Button, ConfirmDialog } from '@/design-system/primitives';
import { useQuery, type HostDetailView } from '@/services';
import { PORTABLE_ACK_VERSION } from '@/services/limits';
import { translateMessage } from '@/shared/i18n/translate-message';
import { useHostCore } from '../hooks/use-host-core';
import { coreNeeds } from '../lib/host-core';
import { HostJob } from './HostJob';

/** The Koda that works on the host itself: which version, and what it waits for (L24b §4.3, §9). */
export function HostCore({ host }: { host: HostDetailView }) {
  const { t } = useTranslation('hosts');
  const own = useQuery('system.info', {}).data?.coreVersion;
  const core = useHostCore(host);
  const [asking, setAsking] = useState<'stop' | 'portable' | null>(null);
  const needs = coreNeeds(host, own);
  if (!needs) return null;
  const online = host.linkState === 'online';
  /** Koda has no build for this system, so the person decides whether it runs on the Node there. */
  const portable = host.capabilities?.portable;
  const asks =
    portable !== undefined &&
    (host.coreVersion === undefined || host.error?.key === 'host.portable_ack_required');
  const install = () => (asks ? setAsking('portable') : void core.install());
  const button = (label: string, work: () => void, quiet = false): ReactNode => (
    <Button
      size="sm"
      variant={quiet ? 'ghost' : 'secondary'}
      disabled={!online}
      loading={core.pending}
      onClick={work}
    >
      {label}
    </Button>
  );
  return (
    <section aria-label={t('core.title')} className="flex flex-col items-start gap-2">
      <h4 className="text-xs font-medium text-fg">{t('core.title')}</h4>
      <p className="text-xs text-fg-secondary">
        {asks && needs.text === 'none'
          ? t('core.portable.none')
          : t(`core.${needs.text}`, { version: host.coreVersion, own })}
      </p>
      {portable && host.mode === 'remote-core' ? (
        <p className="text-xs text-fg-muted">{t('core.portable.missing')}</p>
      ) : null}
      {(['node', 'script'] as const).map((name) =>
        portable?.[name] === false ? (
          <p key={name} className="text-xs text-warning">
            {t(`core.portable.${name}`)}
          </p>
        ) : null,
      )}
      {core.jobId ? (
        <HostJob jobId={core.jobId} said={core.said} hear={core.hear} done={t('core.done')} />
      ) : null}
      {core.refused ? (
        <p role="alert" className="text-xs text-danger">
          {translateMessage(core.refused.messageRef)}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {needs.step === 'install' && !core.working ? button(t('core.install'), install) : null}
        {needs.step === 'again' && !core.working ? button(t('core.again'), install) : null}
        {needs.step === 'update' && !core.working
          ? button(t('core.update'), asks ? install : () => void core.update())
          : null}
        {needs.step === 'stop' ? button(t('core.stopAndUpdate'), () => setAsking('stop')) : null}
        {needs.step === 'repair' && !core.working ? button(t('core.repair'), install, true) : null}
        {needs.step === 'here' ? (
          <Link to="/settings/about" className="text-xs underline underline-offset-2">
            {t('core.updateHere')}
          </Link>
        ) : null}
      </div>
      {host.capabilities?.forwards.streamLocal === false ? (
        <p className="text-xs text-fg-muted">{t('core.sharedPort')}</p>
      ) : null}
      {!online && needs.step && needs.step !== 'here' ? (
        <p className="text-xs text-fg-muted">{t('core.connectFirst')}</p>
      ) : null}
      <ConfirmDialog
        open={asking === 'stop'}
        onOpenChange={() => setAsking(null)}
        title={t('core.stopTitle', { name: host.name })}
        description={t('core.stopText')}
        confirmLabel={t('core.stopConfirm')}
        cancelLabel={t('common:actions.cancel')}
        onConfirm={core.stopAndUpdate}
      />
      <ConfirmDialog
        open={asking === 'portable'}
        onOpenChange={() => setAsking(null)}
        tone="neutral"
        title={t('core.portable.title', { name: host.name })}
        description={t('core.portable.risk')}
        confirmLabel={t('core.portable.confirm')}
        cancelLabel={t('common:actions.cancel')}
        onConfirm={() => core.install({ portableAckVersion: PORTABLE_ACK_VERSION })}
      />
    </section>
  );
}
