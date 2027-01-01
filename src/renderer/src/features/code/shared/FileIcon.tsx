import { FileCode2, FileJson, FileText, FileType, type LucideIcon } from 'lucide-react';
import { cn } from '@/shared/lib/cn';

const byExtension: Record<string, LucideIcon> = {
  ts: FileCode2,
  tsx: FileCode2,
  js: FileCode2,
  jsx: FileCode2,
  json: FileJson,
  yaml: FileType,
  yml: FileType,
  md: FileText,
};

export interface FileIconProps {
  path: string;
  className?: string;
}

/** Quiet file-type icon for file rows. */
export function FileIcon({ path, className }: FileIconProps) {
  const Icon = byExtension[path.split('.').pop()?.toLowerCase() ?? ''] ?? FileText;
  return (
    <Icon
      strokeWidth={1.75}
      aria-hidden
      className={cn('size-3.5 shrink-0 text-fg-muted', className)}
    />
  );
}
