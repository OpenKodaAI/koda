import type { ArtifactDocBlock } from '@/domain';
import { DocBlocks } from '../viewer/DocBlocks';

export interface PageThumbProps {
  url: string;
  blocks: ArtifactDocBlock[];
}

/** The page in a small browser window: traffic lights, address, then the page itself. */
export function PageThumb({ url, blocks }: PageThumbProps) {
  return (
    <div
      data-theme="light"
      className="absolute flex flex-col overflow-hidden rounded-lg bg-raised shadow-md"
      style={{ left: 44, top: 40, width: 424, height: 384 }}
    >
      <div className="flex h-10 shrink-0 items-center gap-3 border-b border-line bg-inset px-4">
        <span className="flex gap-1.5">
          <span className="size-2.5 rounded-full bg-fg-faint" />
          <span className="size-2.5 rounded-full bg-fg-faint" />
          <span className="size-2.5 rounded-full bg-fg-faint" />
        </span>
        <span className="flex h-6 min-w-0 flex-1 items-center justify-center truncate rounded-md bg-surface px-3 text-xs text-fg-muted">
          {url.replace(/^https?:\/\//, '')}
        </span>
      </div>
      <div className="flex flex-col items-center px-10 pt-10 text-center">
        <DocBlocks blocks={blocks} className="items-center [&_ol]:text-left" />
      </div>
    </div>
  );
}
