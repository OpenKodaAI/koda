import {
  BookOpen,
  ChartColumn,
  Clock,
  CodeXml,
  Database,
  Folder,
  Globe,
  Mail,
  Search,
  SquareTerminal,
  type LucideIcon,
} from 'lucide-react';
import { BrandIcon } from '@/design-system/brands';
import { conceptIcons } from '@/design-system/icons';

/** What a server is for, read from its name. The first match wins. */
const rules: [RegExp, LucideIcon][] = [
  [/file|folder|drive|disk/, Folder],
  [/analytic|metric|chart|report/, ChartColumn],
  [/memory|recall/, conceptIcons.memory],
  [/shell|terminal|command/, SquareTerminal],
  [/postgres|sql|database|redis|mongo|\bdb\b/, Database],
  [/playwright|browser|puppeteer|chrome|fetch|web/, Globe],
  [/doc|wiki|knowledge/, BookOpen],
  [/search|find/, Search],
  [/mail/, Mail],
  [/time|calendar|clock/, Clock],
  [/git|code|lint/, CodeXml],
];

/** The icon of an MCP server by what its name says it does; the MCP mark when it says nothing. */
export function McpServerIcon({ name }: { name: string }) {
  const text = name.toLowerCase();
  const Icon = rules.find(([rule]) => rule.test(text))?.[1];
  return (
    <span className="flex size-6 shrink-0 items-center justify-center text-fg-secondary">
      {Icon ? (
        <Icon aria-hidden strokeWidth={1.75} className="size-4.5" />
      ) : (
        <BrandIcon brand="mcp" size={20} label={null} />
      )}
    </span>
  );
}
