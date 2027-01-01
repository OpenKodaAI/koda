import {
  FilePen,
  FilePlus2,
  FileText,
  Lightbulb,
  Globe,
  Search,
  SquareTerminal,
  Trash2,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import type { ToolCall } from '@/domain';

export const toolIcons: Record<ToolCall['kind'], LucideIcon> = {
  read: FileText,
  edit: FilePen,
  create: FilePlus2,
  delete: Trash2,
  run: SquareTerminal,
  search: Search,
  web: Globe,
  think: Lightbulb,
  tool: Wrench,
};
