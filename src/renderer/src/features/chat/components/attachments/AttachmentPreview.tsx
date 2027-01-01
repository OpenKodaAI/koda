import { useEffect, useState, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, Skeleton } from '@/design-system/primitives';
import type { MessageAttachment } from '@/domain';
import { parseBlobRef, readBlob, useDataLayer } from '@/services';
import { formatBytes } from '@/shared/lib/format';

const TEXT_LIMIT = 2_000_000;
function readText(blob: Blob, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.onabort = () => reject(new DOMException('Cancelled', 'AbortError'));
    signal.addEventListener('abort', () => reader.abort(), { once: true });
    reader.readAsText(blob);
  });
}
function downloadFile(blob: Blob, name: string) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = name.replace(/[\\/]/g, '-');
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function AttachmentPreview({ file, close }: { file: MessageAttachment; close: () => void }) {
  const { t, i18n } = useTranslation('chat');
  const layer = useDataLayer();
  const ref = 'koda-blob://' + file.blobId;
  const text =
    file.sizeBytes <= TEXT_LIMIT &&
    (file.mime.startsWith('text/') || file.mime === 'application/json');
  const [preview, setPreview] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const transfer = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!text) return;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      try {
        const bytes = await readBlob(layer, parseBlobRef(ref), { signal });
        const content = await readText(bytes, signal);
        if (!signal.aborted) setPreview(content);
      } catch {
        if (!signal.aborted) setFailed(true);
      }
    })();
    return () => controller.abort();
  }, [layer, ref, text]);
  useEffect(() => () => transfer.current?.abort(), []);
  const download = async () => {
    const controller = new AbortController();
    transfer.current = controller;
    const { signal } = controller;
    setDownloading(true);
    try {
      const blob = await readBlob(layer, parseBlobRef(ref), { signal });
      if (!signal.aborted) downloadFile(blob, file.name);
    } catch {
      if (!signal.aborted) setFailed(true);
    } finally {
      setDownloading(false);
    }
  };
  return (
    <Dialog
      open
      title={file.name}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      closeLabel={t('common:actions.close')}
    >
      <div className="flex min-w-0 flex-col gap-3">
        <span className="text-xs text-fg-muted">
          {file.mime} · {formatBytes(file.sizeBytes, i18n.language)}
        </span>
        {file.flags?.executable ? <p className="text-warning">{t('uploads.executable')}</p> : null}
        {file.flags?.extension_mismatch ? (
          <p className="text-warning">{t('uploads.mismatch')}</p>
        ) : null}
        {failed ? (
          <p role="alert" className="text-sm text-danger">
            {t('uploads.previewFailed')}
          </p>
        ) : null}
        {preview !== undefined ? (
          <pre
            // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable text must be reachable by keyboard
            tabIndex={0}
            aria-label={file.name}
            className="max-h-80 overflow-auto text-sm break-words whitespace-pre-wrap"
          >
            {preview}
          </pre>
        ) : text && !failed ? (
          <Skeleton lines={3} />
        ) : null}
        <Button disabled={downloading} onClick={() => void download()}>
          {t('common:actions.download')}
        </Button>
      </div>
    </Dialog>
  );
}
