import { ChevronRight, Plus } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { MascotLoader } from '@/design-system/mascots';
import { Badge, ComingSoon, StatusDot, type BadgeTone } from '@/design-system/primitives';

export interface ConnectedItem {
  id: string;
  /** The logo, 20px. */
  icon: ReactNode;
  name: string;
  /** Where its own page opens. */
  href: string;
  /** One short line: what it brings, or whose it is. */
  detail?: string;
  /** What is wrong with it, when something is. */
  problem?: { tone: BadgeTone; label: string };
}

export interface ConnectedListProps {
  items?: ConnectedItem[];
  /** The Core does not serve the list yet: "Coming soon" instead of the loader. */
  unavailable?: boolean;
  /** What the mark of one that works says. */
  workingLabel: string;
  addTo: string;
  addLabel: string;
}

const row =
  'group/row -mx-3 flex min-h-12 items-center gap-3.5 rounded-xl px-3 text-base text-fg transition-colors duration-(--duration-fast) hover:bg-hover';

/**
 * What is connected, one row each: its logo, whose it is, and a mark that says it works. What
 * needs a person says so in the place of the mark (R5811). The last row adds one.
 */
export function ConnectedList({
  items,
  unavailable,
  workingLabel,
  addTo,
  addLabel,
}: ConnectedListProps) {
  if (unavailable) return <ComingSoon />;
  if (!items) return <MascotLoader variant="inline" className="py-4" />;
  const ordered = [...items].sort((a, b) => Number(Boolean(b.problem)) - Number(!!a.problem));
  return (
    <ul className="flex flex-col">
      {ordered.map(({ id, icon, name, href, detail, problem }) => (
        <li key={id}>
          <Link to={href} className={row}>
            <span className="flex size-6 shrink-0 items-center justify-center">{icon}</span>
            <span className="shrink-0">{name}</span>
            <span className="min-w-0 flex-1 truncate text-sm text-fg-muted">{detail}</span>
            {problem ? (
              <Badge tone={problem.tone} dot size="sm">
                {problem.label}
              </Badge>
            ) : (
              <StatusDot tone="success" size={6} label={workingLabel} />
            )}
            <ChevronRight
              aria-hidden
              strokeWidth={1.75}
              className="size-4 text-fg-faint transition-colors duration-(--duration-fast) group-hover/row:text-fg-muted"
            />
          </Link>
        </li>
      ))}
      <li>
        <Link to={addTo} className={`${row} text-fg-secondary hover:text-fg`}>
          <span className="flex size-6 shrink-0 items-center justify-center">
            <Plus aria-hidden strokeWidth={1.75} className="size-4.5" />
          </span>
          {addLabel}
        </Link>
      </li>
    </ul>
  );
}
