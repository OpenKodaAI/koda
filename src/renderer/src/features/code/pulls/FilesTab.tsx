import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PullRequestView as PullRequest } from '@/services/code';
import { cn } from '@/shared/lib/cn';
import { buildFileTree, type FileTreeNode } from '../lib/file-tree';
import { prKey } from '../store/review-store';
import { useCommand, useQuery, usePagedQuery, type PagedQueryResult } from '@/services';
import { CodeQueryState, MoreRows } from '../shared/CodeQueryState';
import { CommandError } from '../shared/CommandError';
import { hasRows, lastValue, projectInput, pullInput } from '@/services/code';
import { ChangeNotes } from '../changes/ChangeNotes';
import { DiffViewer } from '../diff/DiffViewer';
import { DiffStat } from '../shared/DiffStat';
import { FileIcon } from '../shared/FileIcon';
import { ReviewThread } from './ReviewThread';
import type { DiffFile } from '@/domain';

export interface FilesTabProps {
  pr: PullRequest;
  timeline: PagedQueryResult<unknown>;
  userName: string;
}

/** File tree + the shared diff viewer, with review threads inline. */
export function FilesTab({ pr, userName, timeline }: FilesTabProps) {
  const { t } = useTranslation('code');
  const key = prKey(pr.repoId, pr.number);
  const scope = `pr:${projectInput(pr.repoId).repoId}#${pr.number}`;
  const [selected, setSelected] = useState<string>();
  const input = pullInput(pr.repoId, pr.number);
  const files = usePagedQuery('code.pullFiles', input);
  const local = useQuery('code.listNotes', { scope });
  const addNote = useCommand('code.addNote');
  const publish = useCommand('code.addReviewComment');
  const file = files.items.find((f) => f.path === selected) ?? files.items[0];
  const index = file ? files.items.indexOf(file) : -1;
  const tree = buildFileTree(files.items, (f) => f.path);
  const diff = useQuery('code.pullDiff', { ...input, path: file?.path ?? '' }, { enabled: !!file });
  if (!hasRows(files)) return <CodeQueryState query={files} />;
  const shown = lastValue(diff);
  if (!file)
    return (
      <div>
        <p className="p-6 text-sm text-fg-muted">{t('pulls.noFiles')}</p>
        <MoreRows query={files} />
      </div>
    );
  return (
    <div className="flex min-h-0 flex-1">
      <nav
        aria-label={t('pulls.files')}
        className="w-64 shrink-0 overflow-y-auto border-r border-line p-1.5"
      >
        <TreeNodes nodes={tree} depth={0} selected={file.path} onSelect={setSelected} />
        <MoreRows query={files} />
        <MoreRows query={timeline} />
        <CodeQueryState query={local} />
      </nav>
      <div className="flex min-w-0 flex-1 flex-col">
        <CommandError error={publish.error ?? addNote.error} />
        <CodeQueryState query={diff} />
        {shown ? (
          <DiffViewer
            key={file.path}
            className="flex-1"
            file={shown}
            cacheKey={`${key}:${file.path}`}
            userName={userName}
            onPrev={index > 0 ? () => setSelected(files.items[index - 1]?.path) : undefined}
            onNext={
              index < files.items.length - 1
                ? () => setSelected(files.items[index + 1]?.path)
                : undefined
            }
            renderNotes={(side, line) => {
              const threads = pr.comments.filter(
                (c) => c.path === file.path && c.line === line && (c.side ?? 'new') === side,
              );
              const mine = (local.data ?? []).filter(
                (n) =>
                  n.path === file.path &&
                  n.side === side &&
                  n.line === line &&
                  (!n.commitSha || n.commitSha === pr.headSha),
              );
              if (threads.length === 0 && mine.length === 0) return null;
              return (
                <>
                  {threads.map((thread) => (
                    <ReviewThread
                      key={thread.id}
                      thread={thread}
                      subject={input}
                      cacheKey={`${key}:${file.path}`}
                      userName={userName}
                    />
                  ))}
                  {mine.length ? <ChangeNotes scope={scope} notes={mine} /> : null}
                </>
              );
            }}
            onPublish={async (side, line, body) =>
              !!(await publish.run({ ...input, path: file.path, side, line, body }))
            }
            onAddNote={async (side, line, body) =>
              !!(await addNote.run({ scope, path: file.path, side, line, body }))
            }
          />
        ) : null}
      </div>
    </div>
  );
}

interface TreeNodesProps {
  nodes: FileTreeNode<Pick<DiffFile, 'path' | 'added' | 'removed'>>[];
  depth: number;
  selected: string;
  onSelect: (path: string) => void;
}

function TreeNodes({ nodes, depth, selected, onSelect }: TreeNodesProps) {
  return (
    <>
      {nodes.map((node) =>
        node.kind === 'dir' ? (
          <div key={node.path}>
            <div
              className="flex h-7 items-center truncate text-xs text-fg-muted"
              style={{ paddingLeft: 8 + depth * 12 }}
            >
              {node.name}
            </div>
            <TreeNodes
              nodes={node.children}
              depth={depth + 1}
              selected={selected}
              onSelect={onSelect}
            />
          </div>
        ) : (
          <button
            key={node.path}
            type="button"
            onClick={() => onSelect(node.path)}
            aria-current={node.path === selected || undefined}
            className={cn(
              'flex h-7 w-full items-center gap-2 rounded-md pr-2 text-left text-sm',
              node.path === selected ? 'bg-selected text-fg' : 'text-fg-secondary hover:bg-hover',
            )}
            style={{ paddingLeft: 8 + depth * 12 }}
          >
            <FileIcon path={node.path} />
            <span className="min-w-0 flex-1 truncate">{node.name}</span>
            <DiffStat added={node.item.added} removed={node.item.removed} />
          </button>
        ),
      )}
    </>
  );
}
