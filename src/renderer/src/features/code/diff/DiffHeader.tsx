import {
  ChevronDown,
  ChevronUp,
  Columns2,
  Copy,
  ExternalLink,
  Rows3,
  WrapText,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useCommand } from '@/services';
import { treeInput } from '@/services/code';
import type { DiffFile } from '@/domain';
import { IconButton, SegmentedControl, toast } from '@/design-system/primitives';
import { splitPath } from '../lib/file-tree';
import type { DiffMode } from '../store/changes-store';
import { DiffStat } from '../shared/DiffStat';
import { FileStatusLetter } from '../shared/FileStatusLetter';

export interface DiffHeaderProps {
  file: DiffFile;
  editor?: { worktreeId: string; revealOnly: boolean };
  mode: DiffMode;
  wrap: boolean;
  onModeChange: (mode: DiffMode) => void;
  onToggleWrap: () => void;
  onPrev?: () => void;
  onNext?: () => void;
}

/** Path, status and +/− on the left; navigation and view switches on the right. */
export function DiffHeader({
  file,
  editor,
  mode,
  wrap,
  onModeChange,
  onToggleWrap,
  onPrev,
  onNext,
}: DiffHeaderProps) {
  const { t } = useTranslation('code');
  const { name, dir } = splitPath(file.path);
  const open = useCommand('code.openInEditor');
  async function showFile() {
    if (!editor) return;
    const result = await open.run({ ...treeInput(editor.worktreeId), path: file.path });
    if (result)
      toast({
        title: t(result.revealed ? 'diff.revealed' : 'diff.openedInEditor'),
        description: file.path,
        duration: 2500,
      });
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(file.path);
      toast({ title: t('diff.copied'), description: file.path, tone: 'success', duration: 2000 });
    } catch {
      toast({ title: t('diff.copyFailed'), tone: 'danger' });
    }
  }
  return (
    <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line bg-canvas px-3">
      <FileStatusLetter status={file.status} />
      <div className="flex min-w-0 items-baseline font-mono text-xs" title={file.path}>
        {file.previousPath ? (
          <span className="hidden shrink-0 text-fg-muted @2xl:inline">{file.previousPath} → </span>
        ) : null}
        {dir ? (
          <span className="hidden min-w-0 truncate text-fg-muted [direction:rtl] @lg:inline">
            <bdi>{dir}/</bdi>
          </span>
        ) : null}
        <span className="min-w-0 truncate font-medium text-fg">{name}</span>
      </div>
      <IconButton
        size="sm"
        label={t('diff.copyPath')}
        onClick={() => void copy()}
        className="hidden shrink-0 @xl:inline-flex"
      >
        <Copy strokeWidth={1.75} />
      </IconButton>
      <DiffStat added={file.added} removed={file.removed} className="hidden @lg:inline-flex" />
      <div className="ml-auto flex shrink-0 items-center gap-1">
        {onPrev || onNext ? (
          <span className="hidden items-center gap-1 @md:flex">
            <IconButton size="sm" label={t('diff.prevFile')} onClick={onPrev} disabled={!onPrev}>
              <ChevronUp strokeWidth={1.75} />
            </IconButton>
            <IconButton size="sm" label={t('diff.nextFile')} onClick={onNext} disabled={!onNext}>
              <ChevronDown strokeWidth={1.75} />
            </IconButton>
            <span aria-hidden className="mx-1 h-4 w-px bg-line" />
          </span>
        ) : null}
        <SegmentedControl<DiffMode>
          size="sm"
          aria-label={t('diff.view')}
          value={mode}
          onValueChange={onModeChange}
          options={[
            {
              value: 'unified',
              label: <span className="sr-only @3xl:not-sr-only">{t('diff.unified')}</span>,
              icon: <Rows3 strokeWidth={1.75} />,
            },
            {
              value: 'split',
              label: <span className="sr-only @3xl:not-sr-only">{t('diff.split')}</span>,
              icon: <Columns2 strokeWidth={1.75} />,
            },
          ]}
        />
        <IconButton
          size="sm"
          label={t('diff.wrap')}
          active={wrap || mode === 'split'}
          disabled={mode === 'split'}
          aria-pressed={wrap}
          onClick={onToggleWrap}
        >
          <WrapText strokeWidth={1.75} />
        </IconButton>
        {editor && (
          <IconButton
            size="sm"
            label={t(editor.revealOnly ? 'diff.reveal' : 'diff.openFile')}
            disabled={open.state === 'pending'}
            onClick={() => void showFile()}
          >
            <ExternalLink strokeWidth={1.75} />
          </IconButton>
        )}
      </div>
    </div>
  );
}
