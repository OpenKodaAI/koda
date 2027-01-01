import type { ArtifactDocBlock } from '@/domain';
import { cn } from '@/shared/lib/cn';

export interface DocBlocksProps {
  blocks: ArtifactDocBlock[];
  className?: string;
}

/** Headings, paragraphs, lists and tables of a document, typeset for a page. */
export function DocBlocks({ blocks, className }: DocBlocksProps) {
  return (
    <div className={cn('flex flex-col gap-3 text-sm leading-6 text-fg-secondary', className)}>
      {blocks.map((block, i) => {
        switch (block.kind) {
          case 'h1':
            return (
              <h3 key={i} className="text-2xl font-semibold tracking-tight text-fg">
                {block.text}
              </h3>
            );
          case 'h2':
            return (
              <h4 key={i} className="pt-2 text-base font-semibold text-fg">
                {block.text}
              </h4>
            );
          case 'p':
            return <p key={i}>{block.text}</p>;
          case 'list': {
            const Tag = block.ordered ? 'ol' : 'ul';
            return (
              <Tag
                key={i}
                className={cn(
                  'flex flex-col gap-1 pl-5',
                  block.ordered ? 'list-decimal' : 'list-disc',
                )}
              >
                {block.items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </Tag>
            );
          }
          case 'table':
            return (
              <table key={i} className="w-full border-collapse text-left text-xs">
                <tbody>
                  {block.rows.map((row, r) => (
                    <tr key={r} className={r === 0 ? 'bg-inset font-medium text-fg' : undefined}>
                      {row.map((cell, c) => (
                        <td key={c} className="border border-line px-2.5 py-1.5">
                          {cell}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            );
          default:
            return null;
        }
      })}
    </div>
  );
}
