import {
  Blocks,
  BookOpen,
  Bot,
  Brain,
  CalendarClock,
  ChartColumn,
  CircleDot,
  CirclePlay,
  CodeXml,
  Cpu,
  FileDiff,
  FolderGit2,
  Gauge,
  GitBranch,
  GitPullRequest,
  GraduationCap,
  HardDrive,
  Hash,
  House,
  Inbox,
  KeyRound,
  Lightbulb,
  ListChecks,
  MessageSquare,
  MousePointerClick,
  Package,
  Repeat,
  Server,
  ServerCog,
  Settings,
  ShieldCheck,
  Smartphone,
  SquareTerminal,
  Wallet,
  Webhook,
  Workflow,
  Wrench,
  Zap,
  type LucideIcon,
} from 'lucide-react';

/**
 * One lucide icon per product concept. Use these wherever the concept itself is shown (nav,
 * tabs, search results, section headers, empty states) so the same idea always looks the same.
 * Actions on a concept (add, edit, delete) keep their own action icons.
 */
export const conceptIcons = {
  /** The start screen: the day's summary. */
  home: House,
  agent: Bot,
  chat: MessageSquare,
  channel: Hash,
  task: ListChecks,
  automation: Workflow,
  /** Schedule trigger (cron, every weekday…). */
  schedule: CalendarClock,
  /** Event trigger (something happened in an integration). */
  event: Zap,
  routine: Repeat,
  integration: Blocks,
  mcpServer: ServerCog,
  /** Providers and models: the "brain" an agent runs on. Use ProviderIcon/ModelIcon for a specific one. */
  provider: Cpu,
  model: Cpu,
  /** Model reasoning / thinking / effort. */
  reasoning: Lightbulb,
  memory: Brain,
  knowledge: BookOpen,
  skill: GraduationCap,
  /** A tool call or a tool an agent may use. */
  tool: Wrench,
  artifact: Package,
  inbox: Inbox,
  report: ChartColumn,
  spend: Wallet,
  project: FolderGit2,
  code: CodeXml,
  changes: FileDiff,
  pullRequest: GitPullRequest,
  issue: CircleDot,
  pipeline: CirclePlay,
  terminal: SquareTerminal,
  branch: GitBranch,
  settings: Settings,
  /** A computer the work runs on: this one, or one reached over SSH. */
  host: Server,
  /** What an agent may do. A specific mode: `permissionModeIcons`. */
  permission: ShieldCheck,
  /** Space on the disk. */
  storage: HardDrive,
  /** A budget or a cap. */
  limit: Gauge,
  /** Mouse, keyboard and screen of the desktop. */
  computer: MousePointerClick,
  /** Koda opened from another device. */
  remote: Smartphone,
  webhook: Webhook,
  /** A key, a password or a token. */
  secret: KeyRound,
} satisfies Record<string, LucideIcon>;

export type Concept = keyof typeof conceptIcons;
