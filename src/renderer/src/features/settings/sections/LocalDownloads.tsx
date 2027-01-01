import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge, Button, ConfirmDialog } from '@/design-system/primitives';
import { useCommand, useDataLayer, useQuery, type OutputOf } from '@/services';
import { formatBytes, formatNumber } from '@/shared/lib/format';
import { useDialogTrigger } from '../lib/use-dialog-trigger';
import { QueryNotice } from '../components/QueryNotice';

type Assets = NonNullable<OutputOf<'memory.embeddingStatus'>['assets']>;
const hosts = { e5: 'huggingface.co', ocr: 'raw.githubusercontent.com' };

function AssetNotice({ file }: { file: Assets['e5'] }) {
  const { t } = useTranslation('settings');
  if (file.ready)
    return (
      <Badge size="sm" dot tone="success" role="status">
        {t('memory.ready')}
      </Badge>
    );
  if (file.downloading)
    return (
      <p role="status">
        {t('memory.progress', {
          received: formatBytes(file.received),
          total: formatBytes(file.bytes),
        })}
      </p>
    );
  if (file.error)
    return (
      <span role="alert" className="text-danger">
        {t(file.error === 'embedding.integrity' ? 'memory.integrity' : 'memory.failed')}
      </span>
    );
  return null;
}

function DownloadButton({ kind, file }: { kind: keyof Assets; file: Assets['e5'] }) {
  const { t, i18n } = useTranslation('settings');
  const command = useCommand(
    kind === 'e5' ? 'memory.acceptModelDownload' : 'knowledge.acceptOcrDownload',
  );
  const [open, setOpen] = useState(false);
  const trigger = useDialogTrigger(open);
  const size = t('memory.exactSize', {
    size: formatBytes(file.bytes),
    bytes: formatNumber(file.bytes, i18n.language),
  });
  return (
    <>
      <Button
        ref={trigger}
        size="sm"
        disabled={command.state === 'pending'}
        onClick={() => setOpen(true)}
      >
        {t(`memory.${kind}.${file.error ? 'retry' : 'download'}`)}
      </Button>
      {command.state === 'error' && (
        <p role="alert" className="text-xs text-danger">
          {t('memory.failed')}
        </p>
      )}
      <ConfirmDialog
        tone="neutral"
        open={open}
        onOpenChange={setOpen}
        title={t(`memory.${kind}.download`)}
        description={t('memory.disclosure', { host: hosts[kind], size })}
        cancelLabel={t('memory.cancel')}
        confirmLabel={t('memory.download')}
        onConfirm={async () => {
          await command.run({});
        }}
      />
    </>
  );
}

export function DownloadControl({ kind }: { kind: keyof Assets }) {
  const status = useQuery('memory.embeddingStatus', {});
  const layer = useDataLayer();
  if (status.status !== 'ready' || !status.data?.assets) return <QueryNotice query={status} />;
  const file = status.data.assets[kind];
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-fg-secondary">
      <span className="tabular-nums">{formatBytes(file.bytes)}</span>
      <AssetNotice file={file} />
      {layer.target !== 'pwa' && !file.downloading && !file.ready && (
        <DownloadButton key={file.bytes} kind={kind} file={file} />
      )}
    </div>
  );
}

export function OnboardingLocalSearch() {
  const { t } = useTranslation('settings');
  return (
    <section className="flex flex-col gap-2.5" aria-labelledby="ob-local-search">
      <h2 id="ob-local-search" className="text-xs font-medium text-fg-secondary">
        {t('rows.localSearch.label')}
      </h2>
      <p className="text-xs text-fg-muted">{t('memory.optional')}</p>
      <DownloadControl kind="e5" />
    </section>
  );
}
