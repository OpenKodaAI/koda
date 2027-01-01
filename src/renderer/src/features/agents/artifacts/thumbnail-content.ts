import type { Artifact } from '@/domain';
import { useQuery } from '@/services';
import { trimForThumbnail } from './thumbnail';
export function useThumbnailContent(artifact: Artifact) {
  const result = useQuery(
    'artifacts.content',
    { id: artifact.id, purpose: 'thumbnail', version: artifact.currentVersion },
    { enabled: !artifact.state || artifact.state === 'present' },
  );
  const content = result.data;
  return {
    ...result,
    data: content
      ? { ...trimForThumbnail(content), src: content.type === 'image' ? content.src : undefined }
      : undefined,
  };
}
