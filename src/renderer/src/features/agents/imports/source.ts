import type { ReviewSkill, SkillDetail } from './types';
import { type InputOf, getDataLayer, parseBlobRef, readBlob, readQuery } from '@/services';
type ApprovalId = NonNullable<InputOf<'skills.file'>['approvalId']>;
type ReviewFile = ReviewSkill['files'][number];
async function reviewFile(file: ReviewFile, signal: AbortSignal) {
  if (!file.textBlobId) return file;
  const blob = await readBlob(getDataLayer(), { blobId: file.textBlobId }, { signal });
  return { ...file, text: await blob.text() };
}

async function savedFile(
  skill: SkillDetail,
  file: SkillDetail['files'][number],
  signal: AbortSignal,
  approvalId?: ApprovalId,
): Promise<ReviewFile> {
  const { id, version } = skill;
  const result = await readQuery('skills.file', {
    id,
    path: file.name,
    ...(approvalId ? { approvalId } : { version }),
  });
  const bytes =
    'text' in result
      ? new TextEncoder().encode(result.text)
      : new Uint8Array(
          await (
            await readBlob(getDataLayer(), parseBlobRef(result.blobUrl), { signal })
          ).arrayBuffer(),
        );
  if (bytes.length !== file.sizeBytes) throw new Error('Incomplete file');
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const sha256 = Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join(
    '',
  );
  const item = { ...file, sha256, script: !!file.script };
  if (bytes.includes(0)) return item;
  try {
    return { ...item, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    return item;
  }
}

export async function reviewFiles(
  skill: ReviewSkill | SkillDetail,
  signal: AbortSignal,
  approvalId?: ApprovalId,
) {
  const files: ReviewFile[] = [];
  if ('id' in skill) {
    for (const file of skill.files) {
      signal.throwIfAborted();
      files.push(await savedFile(skill, file, signal, approvalId));
    }
  } else {
    for (const file of skill.files) files.push(await reviewFile(file, signal));
  }
  return files;
}
