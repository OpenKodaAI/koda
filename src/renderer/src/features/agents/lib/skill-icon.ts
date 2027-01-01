import {
  Bug,
  CircleAlert,
  Eye,
  FileText,
  GitPullRequest,
  Globe,
  GraduationCap,
  ListChecks,
  MessageSquare,
  Palette,
  Presentation,
  Rocket,
  ScrollText,
  ShieldCheck,
  Sheet,
  ChartColumn,
  type LucideIcon,
} from 'lucide-react';

/** First match wins, so what a skill makes comes before how it works. */
const rules: [RegExp, LucideIcon][] = [
  [/chart|graph|dashboard/, ChartColumn],
  [/slide|deck|presentation/, Presentation],
  [/spreadsheet|sheet|workbook|\btables?\b|csv/, Sheet],
  [/pull-request|pull request|\bpr\b|diff|refactor/, GitPullRequest],
  [/security|audit|compliance/, ShieldCheck],
  [/bug|triage|flaky|debug/, Bug],
  [/incident|outage|alert/, CircleAlert],
  [/deploy|release|launch|\bship/, Rocket],
  [/research|web|search|competitor/, Globe],
  [/design|copy|brand|illustration/, Palette],
  [/review|critique|lint/, Eye],
  [/summar|digest|weekly|changelog|\blogs?\b/, ScrollText],
  [/plan|checklist|delegate/, ListChecks],
  [/reply|email|message|chat/, MessageSquare],
  [/document|docs?\b|report|brief|proposal/, FileText],
];

/** The icon of what a skill makes, by its name; the icon of the concept when the name says nothing. */
export function skillIcon(skill: { name?: string; title: string }): LucideIcon {
  const text = `${skill.name ?? ''} ${skill.title}`.toLowerCase();
  return rules.find(([rule]) => rule.test(text))?.[1] ?? GraduationCap;
}
