import { acceptsNativeFile, type OutputOf } from '@/services';
import type { MessageAttachment } from '@/domain';
type Profile = Pick<OutputOf<'providers.profile'>, 'input' | 'pdfLimits'>;

export function attachmentWarning(file: MessageAttachment, profile?: Profile) {
  const image = file.mime.startsWith('image/');
  const audio = file.mime.startsWith('audio/');
  const pdf = file.mime === 'application/pdf';
  if (!profile) return image || audio || pdf ? 'unknown' : undefined;
  if (image && !profile.input.includes('image')) return 'image';
  if ((pdf || audio) && !acceptsNativeFile(file, profile)) return pdf ? 'pdf' : 'audio';
  return undefined;
}
