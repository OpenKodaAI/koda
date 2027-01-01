import { ChevronDown, FileCode2 } from 'lucide-react';
import { useState } from 'react';
import { cn } from '@/shared/lib/cn';
import { BlockCard, BlockCardHeader } from '../BlockCard';
import { CopyButton } from '../CopyButton';
import type { BlockOf } from '../types';
import { useBlocksT } from '../use-blocks-t';
import { CodeLines } from './CodeLines';
import {
  COLLAPSE_ABOVE,
  COLLAPSED_LINES,
  LINE_NUMBERS_FROM,
  languageLabel,
  splitLines,
} from './code-lines';
import { useHighlight } from './use-highlight';

export interface CodeBlockProps {
  block: BlockOf<'code'>;
}

/** Highlighted code with language, filename, copy, line numbers and a collapse for long files. */
export function CodeBlock({ block }: CodeBlockProps) {
  const { t } = useBlocksT();
  const lines = splitLines(block.code);
  const highlighted = useHighlight(block.code, block.language);
  const collapsible = lines.length > COLLAPSE_ABOVE;
  const [expanded, setExpanded] = useState(false);
  const visible = collapsible && !expanded ? lines.slice(0, COLLAPSED_LINES) : lines;

  return (
    <BlockCard>
      <BlockCardHeader
        variant="bar"
        icon={<FileCode2 strokeWidth={1.75} />}
        title={
          block.filename ? (
            <span className="font-mono font-normal text-fg-secondary">{block.filename}</span>
          ) : (
            languageLabel(block.language)
          )
        }
        meta={block.filename ? languageLabel(block.language) : undefined}
        actions={<CopyButton text={block.code} />}
      />
      <div className="relative">
        <CodeLines
          lines={visible}
          highlighted={highlighted}
          lineNumbers={lines.length >= LINE_NUMBERS_FROM}
        />
        {collapsible && !expanded ? (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-linear-to-b from-transparent to-inset"
          />
        ) : null}
      </div>
      {collapsible ? (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="flex h-8 w-full items-center justify-center gap-1 border-t border-line text-xs font-medium text-fg-muted transition-colors duration-(--duration-fast) hover:bg-hover hover:text-fg"
        >
          {expanded ? t('code.showLess') : t('code.showAll', { count: lines.length })}
          <ChevronDown
            strokeWidth={1.75}
            className={cn(
              'size-3.5 transition-transform duration-(--duration-base)',
              expanded && 'rotate-180',
            )}
            aria-hidden
          />
        </button>
      ) : null}
    </BlockCard>
  );
}
