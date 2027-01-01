import type { OutputOf } from '@/services';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Avatar, Button } from '@/design-system/primitives';
import {
  pickGrants,
  uploadBytes,
  uploadGrants,
  useBlobUrl,
  useCommand,
  useDataLayer,
} from '@/services';
import { SettingRow } from '../components/SettingRow';

const UPLOAD_LIMIT = 100_000_000;
function readImage(file: File, signal: AbortSignal) {
  return new Promise<Uint8Array>((resolve, reject) => {
    if (file.size > UPLOAD_LIMIT) {
      reject(new Error('upload.too_large'));
      return;
    }
    const reader = new FileReader();
    const abort = () => reader.abort();
    signal.addEventListener('abort', abort, { once: true });
    reader.onloadend = () => signal.removeEventListener('abort', abort);
    reader.onload = () =>
      reader.result instanceof ArrayBuffer
        ? resolve(new Uint8Array(reader.result))
        : reject(new Error('upload.invalid'));
    reader.onerror = reader.onabort = () => reject(new Error('upload.unavailable'));
    reader.readAsArrayBuffer(file);
  });
}

function usePhotoUpload() {
  const layer = useDataLayer();
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const [state, setState] = useState<'idle' | 'uploading' | 'saving' | 'failed'>('idle');
  const [percent, setPercent] = useState(0);
  async function receipt(signal: AbortSignal, file?: File) {
    if (file) {
      const bytes = await readImage(file, signal);
      return uploadBytes(
        layer,
        { name: file.name, bytes },
        { signal, onProgress: (n, total) => setPercent(Math.floor((n * 100) / total)) },
      );
    }
    const grants = await pickGrants(layer, { kind: 'file' });
    if (signal.aborted) return;
    return (await uploadGrants(layer, grants))[0];
  }
  async function choose(file?: File) {
    if (controller.current) return;
    controller.current = new AbortController();
    const { signal } = controller.current;
    setPercent(0);
    setState('uploading');
    let uploadId: string | undefined;
    try {
      uploadId = (await receipt(signal, file))?.uploadId;
      if (uploadId && !signal.aborted) {
        setState('saving');
        await layer.runCommand('profile.setAvatar', { uploadId });
        uploadId = undefined;
      }
      setState('idle');
    } catch {
      setState(signal.aborted ? 'idle' : 'failed');
    } finally {
      controller.current = null;
      if (uploadId) await layer.runCommand('uploads.cancel', { uploadId }).catch(() => undefined);
    }
  }
  return {
    state,
    percent,
    choose,
    cancel: () => controller.current?.abort(),
    desktop: layer.target === 'desktop',
  };
}

export function ProfilePhoto({ user }: { user: OutputOf<'profile.get'> }) {
  const { t } = useTranslation('settings');
  const input = useRef<HTMLInputElement>(null);
  const photo = useBlobUrl(user.avatarUrl);
  const clear = useCommand('profile.clearAvatar');
  const upload = usePhotoUpload();
  const uploading = upload.state === 'uploading';
  const busy = uploading || upload.state === 'saving' || clear.state === 'pending';
  return (
    <SettingRow
      id="profilePhoto"
      below={
        <div className="flex flex-col gap-2 text-xs">
          {busy && (
            <p role="status" className="text-fg-muted">
              {uploading && !upload.desktop
                ? t('profile.uploading', { percent: upload.percent })
                : t('profile.working')}
            </p>
          )}
          {upload.state === 'failed' && (
            <p className="text-danger" role="alert">
              {t('profile.invalid')}
            </p>
          )}
          {clear.state === 'error' && (
            <p className="text-danger" role="alert">
              {t('profile.clearFailed')}
            </p>
          )}
          {photo.status === 'error' && (
            <p className="text-danger" role="alert">
              {t('profile.previewFailed')}
            </p>
          )}
        </div>
      }
    >
      <Avatar key={photo.url} name={user.name} src={photo.url} size="xl" />
      {!upload.desktop && (
        <input
          ref={input}
          hidden
          type="file"
          aria-label={t('profile.upload')}
          accept="image/jpeg,image/png,image/webp"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void upload.choose(file);
          }}
        />
      )}
      <Button
        size="sm"
        disabled={busy}
        onClick={() => (upload.desktop ? void upload.choose() : input.current?.click())}
      >
        {t('profile.choose')}
      </Button>
      {uploading && (
        <Button size="sm" onClick={upload.cancel}>
          {t('profile.cancel')}
        </Button>
      )}
      {user.avatarUrl && (
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void clear.run({})}>
          {t('profile.clear')}
        </Button>
      )}
    </SettingRow>
  );
}
