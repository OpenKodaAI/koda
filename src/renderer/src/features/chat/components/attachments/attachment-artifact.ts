import type { Artifact, ArtifactSource, ArtifactType, MessageAttachment } from '@/domain';
import { fileBrand, fileKind, type FileKind } from '../blocks/simple/file-kind';

const types: Partial<Record<FileKind, ArtifactType>> = {
  pdf: 'pdf',
  sheet: 'sheet',
  slides: 'slides',
  code: 'code',
  doc: 'document',
};

const sources: Record<string, ArtifactSource> = {
  excel: 'microsoft',
  word: 'microsoft',
  powerpoint: 'microsoft',
  'google-sheets': 'google',
  'google-docs': 'google',
  'google-slides': 'google',
};

/**
 * A shared file as an artifact, so the artifact viewer can preview it. Undefined for files the
 * viewer cannot show (archives, audio, unknown types); images open in the lightbox instead.
 * No origin: it is opened from its own conversation.
 */
export function attachmentArtifact(
  attachment: MessageAttachment,
  at: string,
  id: string,
): Artifact | undefined {
  const kind = fileKind(attachment.mime, attachment.name);
  const dot = attachment.name.lastIndexOf('.');
  const extension = dot > 0 ? attachment.name.slice(dot + 1).toLowerCase() : '';
  const type: ArtifactType | undefined =
    kind === 'doc' && extension === 'md' ? 'markdown' : types[kind];
  if (!type) return undefined;
  const brand = fileBrand(attachment.mime, attachment.name);
  return {
    id,
    title: attachment.name,
    kind: type === 'pdf' || type === 'markdown' ? 'document' : type === 'chart' ? 'image' : type,
    type,
    source: brand ? (sources[brand] ?? 'plain') : 'plain',
    extension,
    summary: '',
    createdAt: at,
    updatedAt: at,
    sizeBytes: attachment.sizeBytes,
    agentId: '',
    path: attachment.name,
  };
}
