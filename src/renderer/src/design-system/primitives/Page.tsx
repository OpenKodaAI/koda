import { ArrowLeft } from 'lucide-react';
import type { ReactNode, Ref } from 'react';
import { cn } from '@/shared/lib/cn';
import { IconButton } from './IconButton';
import { ScrollArea } from './ScrollArea';
import { Tooltip } from './Tooltip';

export interface PageProps {
  children: ReactNode;
  className?: string;
}

/** The standard routed-page frame: `PageHeader`, optional `PageToolbar`, then a scrolling `PageBody`. */
export function Page({ children, className }: PageProps) {
  return <div className={cn('flex h-full min-h-0 flex-col', className)}>{children}</div>;
}

export interface PageHeaderProps {
  title: ReactNode;
  icon?: ReactNode;
  /** Where the page belongs: an arrow before the title. It takes the place of the icon. */
  back?: { label: string; onClick: () => void };
  /** One short muted line next to the title. */
  description?: ReactNode;
  /** Item count shown after the title. */
  count?: number;
  /** Buttons on the right. */
  actions?: ReactNode;
  /** A `Tabs` (underline) row under the title. */
  tabs?: ReactNode;
  className?: string;
}

/** 48px title row (+ optional tabs row) with a hairline bottom border. A phone wraps the actions. */
export function PageHeader({
  title,
  icon,
  back,
  description,
  count,
  actions,
  tabs,
  className,
}: PageHeaderProps) {
  return (
    <header className={cn('shrink-0 border-b border-line', className)}>
      <div className="flex min-h-12 items-center gap-3 px-6 max-md:flex-wrap max-md:gap-y-1 max-md:py-2">
        <div className="flex min-w-0 flex-1 items-center gap-2 max-md:min-w-24">
          {back ? (
            <Tooltip content={back.label} side="bottom">
              <IconButton label={back.label} onClick={back.onClick} className="-ml-2">
                <ArrowLeft strokeWidth={1.75} />
              </IconButton>
            </Tooltip>
          ) : icon ? (
            <span className="flex shrink-0 text-fg-muted [&_svg:not([class*='size-'])]:size-4">
              {icon}
            </span>
          ) : null}
          <h1 className="truncate text-lg font-medium">{title}</h1>
          {count !== undefined ? (
            <span className="shrink-0 text-sm text-fg-muted tabular">{count}</span>
          ) : null}
          {description ? (
            <p className="ml-1 hidden min-w-0 shrink-99 truncate text-sm text-fg-muted md:block">
              {description}
            </p>
          ) : null}
        </div>
        {actions ? (
          <div className="flex shrink-0 items-center gap-1.5 max-md:shrink max-md:flex-wrap">
            {actions}
          </div>
        ) : null}
      </div>
      {tabs ? (
        <div className="flex h-10 items-end px-6 max-md:overflow-x-auto max-md:overflow-y-hidden">
          {tabs}
        </div>
      ) : null}
    </header>
  );
}

export interface PageToolbarProps {
  children: ReactNode;
  className?: string;
}

/** Optional 40px row under the header for filters, view switches and search. */
export function PageToolbar({ children, className }: PageToolbarProps) {
  return (
    <div
      className={cn(
        'flex h-10 shrink-0 items-center gap-2 border-b border-line px-6 text-sm max-md:overflow-x-auto max-md:overflow-y-hidden',
        className,
      )}
    >
      {children}
    </div>
  );
}

const maxWidths = {
  sm: 'max-w-2xl',
  md: 'max-w-4xl',
  lg: 'max-w-6xl',
  full: 'max-w-none',
} as const;

export interface PageBodyProps {
  children: ReactNode;
  /** 24px padding around the content. Default true. */
  padded?: boolean;
  /** Centered measure: sm 672 · md 896 · lg 1152 · full (default). */
  maxWidth?: keyof typeof maxWidths;
  className?: string;
  /** Classes for the outer scroll area. */
  scrollClassName?: string;
  viewportRef?: Ref<HTMLDivElement>;
}

/** Scrolling content region of a page. */
export function PageBody({
  children,
  padded = true,
  maxWidth = 'full',
  className,
  scrollClassName,
  viewportRef,
}: PageBodyProps) {
  return (
    <ScrollArea className={cn('min-h-0 flex-1', scrollClassName)} viewportRef={viewportRef}>
      <div className={cn('mx-auto w-full', maxWidths[maxWidth], padded && 'p-6', className)}>
        {children}
      </div>
    </ScrollArea>
  );
}
