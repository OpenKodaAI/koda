import type { ArtifactDocBlock } from '@/domain';
import { DocBlocks } from '../viewer/DocBlocks';

export interface DocThumbProps {
  blocks: ArtifactDocBlock[];
  /** Pages in the file; PDFs with more than one show a quiet stack behind the first. */
  pages?: number;
  stack?: boolean;
}

const page = { left: 72, top: 40, width: 368, height: 440 };

/** The first page of a document, on paper. */
export function DocThumb({ blocks, pages = 1, stack = false }: DocThumbProps) {
  const behind = stack ? Math.min(2, pages - 1) : 0;
  return (
    <div data-theme="light" className="absolute inset-0">
      {Array.from({ length: behind }, (_, i) => (
        <div
          key={i}
          className="absolute rounded-md bg-inset shadow-sm"
          style={{
            ...page,
            transform: `translate(${(behind - i) * 12}px, ${(behind - i) * -10}px)`,
          }}
        />
      ))}
      <div
        className="absolute overflow-hidden rounded-md bg-raised px-9 py-8 shadow-md"
        style={page}
      >
        <DocBlocks blocks={blocks} />
      </div>
    </div>
  );
}
