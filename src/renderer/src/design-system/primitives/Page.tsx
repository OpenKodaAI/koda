import { ChevronLeft } from 'lucide-react';
import type { ReactNode, Ref } from 'react';
import { InPageBar, usePageBar } from '@/shared/layout';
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
  /** The mark of what the page is about, such as the service of a repository. Never the page's own icon. */
  mark?: ReactNode;
  /** Where the page belongs: an arrow before the title. */
  back?: { label: string; onClick: () => void };
  /** One short muted line next to the title. */
  description?: ReactNode;
  /** Item count shown after the title. */
  count?: number;
  /** The search of the page, before the buttons. On a phone it has a line of its own. */
  search?: ReactNode;
  /** Buttons on the right. */
  actions?: ReactNode;
  /** A `Tabs` row under the title. */
  tabs?: ReactNode;
  className?: string;
}

/**
 * The name of the page and what can be done on it (+ an optional row of tabs). It lies on the page
 * like the rest: no icon, which the navigation already shows, and no line. On a phone the name and
 * the buttons are in the one bar of the window, and the search and the tabs lie on the page under it.
 */
export function PageHeader({
  title,
  mark,
  back,
  description,
  count,
  search,
  actions,
  tabs,
  className,
}: PageHeaderProps) {
  const bar = usePageBar();
  const glyph = mark ? (
    <span className="flex shrink-0 text-fg-muted [&_svg:not([class*='size-'])]:size-4">{mark}</span>
  ) : null;
  const total =
    count !== undefined ? (
      <span className="shrink-0 text-sm text-fg-muted tabular">{count}</span>
    ) : null;

  if (bar)
    return (
      <>
        <InPageBar
          lead={
            back ? (
              <IconButton size="lg" label={back.label} onClick={back.onClick}>
                <ChevronLeft strokeWidth={1.75} className="size-5.5" />
              </IconButton>
            ) : undefined
          }
          title={
            <>
              {glyph}
              <h1 className="truncate text-lg font-medium">{title}</h1>
              {total}
            </>
          }
          actions={actions}
        />
        {search || tabs ? (
          <header className={cn('flex shrink-0 flex-col gap-2 px-4 pt-1 pb-2', className)}>
            {search ? <div className="flex *:w-full *:max-w-none">{search}</div> : null}
            {tabs ? (
              <div className="-mx-4 flex [scrollbar-width:none] overflow-x-auto overflow-y-hidden px-4">
                {tabs}
              </div>
            ) : null}
          </header>
        ) : null}
      </>
    );

  return (
    <header className={cn('shrink-0', className)}>
      <div className="flex min-h-14 items-center gap-3 px-6 max-md:flex-wrap max-md:gap-y-1 max-md:py-2">
        <div className="flex min-w-0 flex-1 items-center gap-2 max-md:min-w-24">
          {back ? (
            <Tooltip content={back.label} side="bottom">
              <IconButton label={back.label} onClick={back.onClick} className="-ml-2">
                <ChevronLeft strokeWidth={1.75} />
              </IconButton>
            </Tooltip>
          ) : null}
          {glyph}
          <h1 className="truncate text-base font-medium">{title}</h1>
          {total}
          {description ? (
            <p className="ml-1 hidden min-w-0 shrink-99 truncate text-sm text-fg-muted md:block">
              {description}
            </p>
          ) : null}
        </div>
        {search ? (
          <div className="flex shrink-0 max-md:order-last max-md:w-full max-md:*:w-full max-md:*:max-w-none">
            {search}
          </div>
        ) : null}
        {actions ? (
          <div className="flex shrink-0 items-center gap-1.5 max-md:shrink max-md:flex-wrap">
            {actions}
          </div>
        ) : null}
      </div>
      {tabs ? (
        <div className="flex h-10 items-center px-6 pb-2 max-md:overflow-x-auto max-md:overflow-y-hidden">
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
        'flex h-10 shrink-0 items-center gap-2 px-6 text-sm max-md:overflow-x-auto max-md:overflow-y-hidden',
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
      <div
        className={cn('mx-auto w-full', maxWidths[maxWidth], padded && 'px-6 pt-4 pb-8', className)}
      >
        {children}
      </div>
    </ScrollArea>
  );
}
