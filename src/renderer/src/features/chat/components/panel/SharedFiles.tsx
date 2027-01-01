import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SectionHeader } from '@/design-system/primitives';
import type { MediaItem, Message } from '@/domain';
import { useReducedMotion } from '@/shared/preferences';
import { AttachmentPreview } from '../attachments/AttachmentPreview';
import { useOpenFile, type SharedFileRef } from '../attachments/use-open-file';
import { Lightbox } from '../blocks/media/Lightbox';
import { useChat } from '../chat-context';
import { revealMessage, useChatStore } from '../model';
import { SharedFileRow } from './SharedFileRow';
import { sharedFiles, type SharedFile } from './shared-files';

const EMPTY: Message[] = [];

export interface SharedFilesProps {
  /** Hide the whole section while nothing has been shared (sessions). */
  hideWhenEmpty?: boolean;
}

/**
 * Files, images and links shared in the conversation, newest first. Images open in the
 * lightbox, documents in the artifact viewer, links (and anything else) scroll to their message.
 */
export function SharedFiles({ hideWhenEmpty }: SharedFilesProps) {
  const { t } = useTranslation('chat');
  const { conversation } = useChat();
  const reduced = useReducedMotion();
  const messages = useChatStore((state) => state.chats[conversation.id]?.messages ?? EMPTY);
  const files = useMemo(() => sharedFiles(messages), [messages]);
  const [open, setOpen] = useState<number | null>(null);

  const images = files.filter((file) => file.kind === 'image' && file.url);
  const media: MediaItem[] = images.map((file) => ({
    id: file.id,
    src: file.url ?? '',
    alt: file.name,
    width: file.width ?? 1200,
    height: file.height ?? 800,
  }));
  const refs: SharedFileRef[] = files.flatMap((file) =>
    file.kind === 'file' && file.mime
      ? [
          {
            id: file.id,
            at: file.at,
            attachment: file.attachment ?? {
              name: file.name,
              sizeBytes: file.sizeBytes ?? 0,
              mime: file.mime,
            },
          },
        ]
      : [],
  );
  const { openFile, preview, closePreview } = useOpenFile(refs);

  const action = (file: SharedFile): { run: () => void; hint: string } => {
    const image = images.indexOf(file);
    if (image >= 0) return { run: () => setOpen(image), hint: t('attachments.hintImage') };
    const ref = refs.find((item) => item.id === file.id);
    const view = ref ? openFile(ref) : undefined;
    if (view) return { run: view, hint: t('attachments.hintPreview') };
    return { run: () => revealMessage(file.messageId, reduced), hint: t('attachments.hintReveal') };
  };

  if (hideWhenEmpty && files.length === 0) return null;
  return (
    <section className="flex flex-col gap-0.5">
      <SectionHeader title={t('panel.sharedFiles')} count={files.length} />
      {files.length === 0 ? (
        <p className="px-2 py-3 text-xs text-fg-muted">{t('panel.noFiles')}</p>
      ) : (
        files.map((file) => {
          const { run, hint } = action(file);
          return <SharedFileRow key={file.id} file={file} onOpen={run} hint={hint} />;
        })
      )}
      {preview ? (
        <AttachmentPreview key={preview.blobId} file={preview} close={closePreview} />
      ) : null}
      <Lightbox images={media} index={open} onIndexChange={setOpen} />
    </section>
  );
}
