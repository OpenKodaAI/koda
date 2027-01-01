import { ChevronRight, Folder, FolderOpen } from 'lucide-react';
import { useState } from 'react';
import type { FileChange } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { buildFileTree, type FileTreeNode } from '../lib/file-tree';
import { FileRow } from './FileRow';

export interface FileTreeRowsProps {
  changes: FileChange[];
  selectedPath?: string;
  onSelect: (path: string) => void;
  onToggleStage?: (change: FileChange) => void;
  onDiscard?: (change: FileChange) => void;
}

/** Changed files grouped by folder; folders collapse. */
export function FileTreeRows(props: FileTreeRowsProps) {
  const nodes = buildFileTree(props.changes, (change) => change.path);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const toggle = (path: string) =>
    setClosed((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  return <Nodes nodes={nodes} depth={0} closed={closed} onToggleDir={toggle} {...props} />;
}

interface NodesProps extends FileTreeRowsProps {
  nodes: FileTreeNode<FileChange>[];
  depth: number;
  closed: ReadonlySet<string>;
  onToggleDir: (path: string) => void;
}

function Nodes({ nodes, depth, closed, onToggleDir, ...props }: NodesProps) {
  return (
    <>
      {nodes.map((node) =>
        node.kind === 'dir' ? (
          <div key={node.path}>
            <button
              type="button"
              onClick={() => onToggleDir(node.path)}
              aria-expanded={!closed.has(node.path)}
              className="flex h-7 w-full items-center gap-1.5 rounded-md pr-2 text-left text-sm text-fg-secondary hover:bg-hover"
              style={{ paddingLeft: 4 + depth * 12 }}
            >
              <ChevronRight
                strokeWidth={1.75}
                className={cn(
                  'size-3 shrink-0 text-fg-muted transition-transform duration-(--duration-fast)',
                  !closed.has(node.path) && 'rotate-90',
                )}
              />
              {closed.has(node.path) ? (
                <Folder strokeWidth={1.75} className="size-3.5 shrink-0 text-fg-muted" />
              ) : (
                <FolderOpen strokeWidth={1.75} className="size-3.5 shrink-0 text-fg-muted" />
              )}
              <span className="truncate">{node.name}</span>
            </button>
            {closed.has(node.path) ? null : (
              <Nodes
                nodes={node.children}
                depth={depth + 1}
                closed={closed}
                onToggleDir={onToggleDir}
                {...props}
              />
            )}
          </div>
        ) : (
          <FileRow
            key={node.path}
            change={node.item}
            depth={depth + 1}
            selected={props.selectedPath === node.path}
            onSelect={() => props.onSelect(node.path)}
            onToggleStage={props.onToggleStage ? () => props.onToggleStage?.(node.item) : undefined}
            onDiscard={props.onDiscard ? () => props.onDiscard?.(node.item) : undefined}
          />
        ),
      )}
    </>
  );
}
