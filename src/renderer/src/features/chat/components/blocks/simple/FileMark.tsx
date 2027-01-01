import {
  File,
  FileArchive,
  FileAudio,
  FileCode2,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileType2,
  FileVideo,
  Link2,
  Presentation,
  type LucideIcon,
} from 'lucide-react';
import { BrandIcon } from '@/design-system/brands';
import { hueColor, hueSoft } from '@/design-system/mascots';
import { cn } from '@/shared/lib/cn';
import { fileBrand, fileKind, fileKindHues, type FileKind } from './file-kind';

const icons: Record<FileKind, LucideIcon> = {
  pdf: FileType2,
  doc: FileText,
  image: FileImage,
  audio: FileAudio,
  video: FileVideo,
  archive: FileArchive,
  sheet: FileSpreadsheet,
  slides: Presentation,
  code: FileCode2,
  other: File,
};

const boxes = {
  sm: { box: 'size-6 rounded-sm', icon: 14 },
  md: { box: 'size-9 rounded-md', icon: 16 },
  lg: { box: 'size-10 rounded-lg', icon: 18 },
} as const;

export interface FileMarkProps {
  name: string;
  mime: string;
  /** `sm` 24 (chips), `md` 36 (panel rows), `lg` 40 (file cards). */
  size?: keyof typeof boxes;
  className?: string;
}

/**
 * A file's format mark on a tile tinted by kind: the product logo for Office and Workspace files
 * (Excel, Word, Google Docs…), otherwise a type glyph in the kind's hue (PDFs red, sheets green…).
 */
export function FileMark({ name, mime, size = 'sm', className }: FileMarkProps) {
  const link = mime === 'text/uri-list';
  const kind = fileKind(mime, name);
  const brand = link ? undefined : fileBrand(mime, name);
  const hue = link ? null : fileKindHues[kind];
  const { box, icon } = boxes[size];
  const Icon = link ? Link2 : icons[kind];
  return (
    <span
      aria-hidden
      data-file-kind={kind}
      className={cn(
        'flex shrink-0 items-center justify-center',
        box,
        hue === null && 'bg-inset text-fg-secondary',
        className,
      )}
      style={
        hue === null
          ? undefined
          : { background: hueSoft(hue), color: hueColor(hue, { l: 0.66, c: 0.15 }) }
      }
    >
      {brand ? (
        <BrandIcon brand={brand} size={icon} label={null} color />
      ) : (
        <Icon strokeWidth={1.75} style={{ width: icon, height: icon }} />
      )}
    </span>
  );
}
