import { asKodaError, KodaError } from '../../kernel';
import type { BridgeFile, BridgeIntake } from '../../uploads';
import { noticeText, type NoticeKey, type NoticeLocale } from './notices';
import type { ChatMessage, Transport, VendorApi } from './ports';

/** The files of a chat message on their way to the agent (L14 §5.11). */

const NOTICE_OF: Record<BridgeIntake['notices'][number]['key'], NoticeKey> = {
  'upload.too_large': 'file_too_large',
  'upload.image_too_large': 'file_too_large',
  'upload.quota': 'file_no_space',
  'upload.not_found': 'file_unavailable',
  'bridge.voice_not_transcribed': 'voice_not_transcribed',
};

const gone = () => new KodaError('net.unreachable');

interface SourceDeps {
  logger: { warn(message: string, data: Record<string, unknown>): void };
  api(accountId: string): VendorApi;
  transport(accountId: string): Transport | undefined;
}

/** The files' notices and transcripts follow the person's own words. */
export function words(
  locale: NoticeLocale,
  message: ChatMessage,
  { notices, transcripts }: BridgeIntake,
): string {
  const said = notices.map(({ key, name }) => noticeText(locale, NOTICE_OF[key], { name }));
  return [message.text, ...said, ...transcripts].filter((part) => part.trim() !== '').join('\n\n');
}

/** A file that the vendor cannot hand over becomes a notice; the message goes on without it. */
export function createSources(deps: SourceDeps) {
  return async function sources(accountId: string, message: ChatMessage, signal: AbortSignal) {
    const transport = deps.transport(accountId);
    if (!transport) throw new KodaError('net.unreachable');
    const api = deps.api(accountId);
    const files: BridgeFile[] = [];
    for (const file of message.files) {
      const { name, voice } = file;
      const tooLarge = { name, voice, size: Infinity, download: () => Promise.reject(gone()) };
      if ((file.size ?? 0) > transport.downloadMax) {
        files.push(tooLarge);
        continue;
      }
      try {
        const { size, ref } = await transport.file(file, signal);
        files.push(
          size > transport.downloadMax
            ? tooLarge
            : { name, voice, size, download: (max) => api.fetch(ref, max, signal) },
        );
      } catch (error) {
        signal.throwIfAborted();
        deps.logger.warn('chat file not found', { code: asKodaError(error).code });
        files.push({ name, voice, size: 0, download: () => Promise.reject(gone()) });
      }
    }
    return files;
  };
}
