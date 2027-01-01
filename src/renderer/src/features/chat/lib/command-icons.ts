import {
  Brain,
  CircleHelp,
  Cpu,
  Download,
  Eraser,
  GitFork,
  ListChecks,
  ListPlus,
  type LucideIcon,
  Minimize2,
  ScanEye,
  Slash,
} from 'lucide-react';

const icons: Record<string, LucideIcon> = {
  plan: ListChecks,
  review: ScanEye,
  remember: Brain,
  task: ListPlus,
  fork: GitFork,
  compact: Minimize2,
  clear: Eraser,
  model: Cpu,
  export: Download,
  help: CircleHelp,
};

/** Icon for a slash command by name; unknown commands get a plain slash. */
export function commandIcon(name: string): LucideIcon {
  return icons[name] ?? Slash;
}
