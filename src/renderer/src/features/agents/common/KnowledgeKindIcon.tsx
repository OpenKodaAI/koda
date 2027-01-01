import { FileText, Folder, GitBranch, Link2, type LucideIcon } from 'lucide-react';
import type { KnowledgeItem } from '@/domain';
import { cn } from '@/shared/lib/cn';

const icons: Record<KnowledgeItem['kind'], LucideIcon> = {
  file: FileText,
  link: Link2,
  folder: Folder,
  repo: GitBranch,
};

export interface KnowledgeKindIconProps {
  kind: KnowledgeItem['kind'];
  className?: string;
}

export function KnowledgeKindIcon({ kind, className }: KnowledgeKindIconProps) {
  const Icon = icons[kind];
  return (
    <Icon
      aria-hidden
      strokeWidth={1.75}
      className={cn('size-4 shrink-0 text-fg-muted', className)}
    />
  );
}
