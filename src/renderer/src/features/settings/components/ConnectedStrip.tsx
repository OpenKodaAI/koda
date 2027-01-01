import { ArrowUpRight, ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { MascotLoader } from '@/design-system/mascots';
import { Badge, Button, ComingSoon, Tooltip, type BadgeTone } from '@/design-system/primitives';

export interface ConnectedItem {
  id: string;
  /** The logo, 20px. */
  icon: ReactNode;
  name: string;
  /** Where its own page opens. */
  href: string;
  /** One short line for the hint: what it brings. */
  detail?: string;
  /** What is wrong with it, when something is. */
  problem?: { tone: BadgeTone; label: string };
}

export interface ConnectedStripProps {
  items?: ConnectedItem[];
  /** The Core does not serve the list yet: "Coming soon" instead of the loader. */
  unavailable?: boolean;
  /** "6 connected". */
  countLabel: (count: number) => string;
  linkTo: string;
  linkLabel: string;
}

/**
 * What is connected, as logos: each one opens its page. Only what needs a person gets a line of
 * its own (R5811).
 */
export function ConnectedStrip({
  items,
  unavailable,
  countLabel,
  linkTo,
  linkLabel,
}: ConnectedStripProps) {
  const broken = items?.filter((item) => item.problem) ?? [];
  const working = items?.filter((item) => !item.problem) ?? [];
  return (
    <div className="flex flex-col">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 py-4">
        {unavailable ? (
          <ComingSoon />
        ) : items ? (
          <div className="flex min-w-0 flex-1 flex-col gap-2.5">
            <p className="text-sm text-fg">{countLabel(working.length)}</p>
            {working.length > 0 ? (
              <ul className="-ml-1.5 flex flex-wrap items-center gap-1">
                {working.map(({ id, icon, name, href, detail }) => (
                  <li key={id}>
                    <Tooltip content={[name, detail].filter(Boolean).join(' · ')}>
                      <Link
                        to={href}
                        aria-label={[name, detail].filter(Boolean).join(' · ')}
                        className="flex size-8 items-center justify-center rounded-md text-fg transition-colors duration-(--duration-fast) hover:bg-hover"
                      >
                        {icon}
                      </Link>
                    </Tooltip>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : (
          <MascotLoader variant="inline" className="flex-1" />
        )}
        <Button
          asChild
          size="sm"
          variant="secondary"
          iconRight={<ArrowUpRight strokeWidth={1.75} className="size-3.5" />}
        >
          <Link to={linkTo}>{linkLabel}</Link>
        </Button>
      </div>
      {broken.map(({ id, icon, name, href, problem }) => (
        <Link
          key={id}
          to={href}
          className="-mx-4 flex min-h-11 items-center gap-3 border-t border-line px-4 text-sm text-fg transition-colors duration-(--duration-fast) hover:bg-hover"
        >
          <span className="flex size-5 shrink-0 items-center justify-center">{icon}</span>
          <span className="min-w-0 flex-1 truncate">{name}</span>
          <Badge tone={problem?.tone} dot size="sm">
            {problem?.label}
          </Badge>
          <ChevronRight aria-hidden strokeWidth={1.75} className="size-4 text-fg-muted" />
        </Link>
      ))}
    </div>
  );
}
