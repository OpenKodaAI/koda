import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { errorCode, uploadBytes, useDataLayer, runCommand, type InputOf } from '@/services';
import type { KnowledgeItem } from '@/domain';
import { toast } from '@/design-system/primitives';
import { translateMessage } from '@/shared/i18n/translate-message';
import { fileItem, missingReading } from '../lib/knowledge';
import type { Reading } from './KnowledgeReading';

type Uploads = InputOf<'knowledge.addFiles'>['uploads'];

const MAX_FILES = 200;
const MAX_FILE_BYTES = 100_000_000;

function selectionError(files: readonly File[]) {
  if (files.length > MAX_FILES) return 'indexing.tooManyFiles';
  if (files.some((file) => file.size > MAX_FILE_BYTES)) return 'indexing.fileTooLarge';
  return undefined;
}

async function discard(uploads: Pick<Uploads[number], 'uploadId'>[]) {
  for (const { uploadId } of uploads)
    await runCommand('uploads.cancel', { uploadId }).catch(() => undefined);
}

export function useIndexing(
  files: readonly File[],
  agentId: string | undefined,
  add: (next: KnowledgeItem[]) => void,
) {
  const { t } = useTranslation('agents');
  const layer = useDataLayer();
  const invalid = selectionError(files);
  const controller = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<number>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => () => controller.current?.abort(), []);

  async function submit(uploads: Uploads, options: Reading) {
    if (!agentId) {
      add(
        uploads.map((ref) => ({
          ...fileItem({ name: ref.name, size: ref.sizeBytes }, new Date().toISOString()),
          ...options,
          uploadId: ref.uploadId,
        })),
      );
      return;
    }
    const { skipped } = await runCommand('knowledge.addFiles', { agentId, uploads, ...options });
    if (!skipped.length) return;
    toast({
      tone: 'danger',
      title: t('indexing.skipped', { count: skipped.length }),
      description: [...new Set(skipped.map((s) => translateMessage({ key: s.code })))].join(' '),
    });
    await discard(skipped);
  }

  async function stage(options: Reading) {
    if (controller.current || invalid || !files.length) return false;
    const operation = new AbortController();
    controller.current = operation;
    const signal = operation.signal;
    setProgress(0);
    setError(undefined);
    const uploads: Uploads = [];
    try {
      for (const file of files) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        signal.throwIfAborted();
        uploads.push(
          await uploadBytes(
            layer,
            { name: file.name, bytes },
            {
              signal,
              onProgress: (done, total) =>
                setProgress(Math.floor(((uploads.length + done / total) * 100) / files.length)),
            },
          ),
        );
      }
      signal.throwIfAborted();
      // A browser can report an empty or generic type. Gate the draft on verified receipts.
      const missing = missingReading(
        uploads.map((ref) => ref.mime),
        options,
      );
      if (missing) {
        await discard(uploads);
        setError(t(missing));
        return false;
      }
      setSaving(true);
      await submit(uploads, options);
      return true;
    } catch (cause) {
      await discard(uploads);
      const key = errorCode(cause);
      if (!signal.aborted) {
        if (key === 'upload.quota') setError(t('indexing.uploadQuota'));
        else setError(key ? translateMessage({ key }) : t('indexing.warning'));
      }
      return false;
    } finally {
      controller.current = null;
      setProgress(undefined);
      setSaving(false);
    }
  }
  return {
    stage,
    progress,
    invalid,
    error: invalid ? t(invalid) : error,
    saving,
    cancel: () => controller.current?.abort(),
  };
}
