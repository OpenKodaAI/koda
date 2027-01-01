import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, ConfirmDialog } from '@/design-system/primitives';
import { useCommand, type HostDetailView } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { formatBytes } from '@/shared/lib/format';
import { useHostJob } from '../hooks/use-host-job';
import { runtimesOf, type HostRuntime } from '../lib/host-runtimes';
import { HostJob } from './HostJob';

/** Node and uv for the MCP servers of a host, and the yes that brings them there (L24b §5.34). */
export function HostRuntimes({ host }: { host: HostDetailView }) {
  const { t } = useTranslation('hosts');
  const runtimes = runtimesOf(host);
  if (runtimes.length === 0) return null;
  return (
    <section aria-label={t('runtimes.title')} className="flex flex-col gap-2">
      <h4 className="text-xs font-medium text-fg">{t('runtimes.title')}</h4>
      {runtimes.map((runtime) => (
        <Runtime key={runtime.kind} host={host} runtime={runtime} />
      ))}
      {host.linkState !== 'online' && runtimes.some(({ offered }) => offered) ? (
        <p className="text-xs text-fg-muted">{t('core.connectFirst')}</p>
      ) : null}
    </section>
  );
}

interface RuntimeProps {
  host: HostDetailView;
  runtime: HostRuntime;
}

function Runtime({ host, runtime: { kind, from, version, offered } }: RuntimeProps) {
  const { t, i18n } = useTranslation('hosts');
  const install = useCommand('hosts.installRuntime');
  const { follow, ...job } = useHostJob();
  const [asking, setAsking] = useState(false);
  const name = t(`runtimes.${kind}`);
  const old = from === 'none' && version !== undefined;
  return (
    <div className="flex flex-col items-start gap-1">
      <p className="text-xs text-fg-secondary">
        {t(`runtimes.from.${old ? 'old' : from}`, { name, version })}
      </p>
      {job.jobId ? (
        <HostJob
          jobId={job.jobId}
          said={job.said}
          hear={job.hear}
          done={t('runtimes.done', { name })}
        />
      ) : null}
      {install.error ? (
        <p role="alert" className="text-xs text-danger">
          {translateMessage(install.error.messageRef)}
        </p>
      ) : null}
      {offered && !job.working ? (
        <Button
          size="sm"
          variant="secondary"
          disabled={host.linkState !== 'online'}
          loading={install.state === 'pending'}
          onClick={() => setAsking(true)}
        >
          {t('runtimes.install', { name, version: offered.version })}
        </Button>
      ) : null}
      {offered ? (
        <ConfirmDialog
          open={asking}
          onOpenChange={setAsking}
          title={t('runtimes.question', { name, host: host.name })}
          description={
            <span className="flex flex-col gap-1 wrap-anywhere">
              <span>
                {offered.version} · {formatBytes(offered.bytes, i18n.language)}
              </span>
              <span>{offered.url}</span>
              <span>{offered.directory}</span>
              <span>{t('runtimes.why')}</span>
            </span>
          }
          tone="neutral"
          confirmLabel={t('runtimes.confirm')}
          cancelLabel={t('common:actions.cancel')}
          onConfirm={() => follow(install.run({ id: host.id as `hst_${string}`, kind }))}
        />
      ) : null}
    </div>
  );
}
