import { ContextMenu as RContextMenu } from 'radix-ui';
import type { ReactElement, ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';
import { floatingMotion, floatingSurface, menuContent } from './floating';
import { MenuKindContext } from './menu-parts';

export interface ContextMenuProps {
  /** Menu items: the same `MenuItem`, `MenuSub`, `MenuSeparator`… used by `Menu`. */
  content: ReactNode;
  /** The area that opens the menu on right-click (rendered with `asChild`). */
  children: ReactElement;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
  className?: string;
}

/** Right-click menu over an area or row. */
export function ContextMenu({
  content,
  children,
  onOpenChange,
  disabled,
  className,
}: ContextMenuProps) {
  return (
    <RContextMenu.Root onOpenChange={onOpenChange} modal={false}>
      <RContextMenu.Trigger asChild disabled={disabled}>
        {children}
      </RContextMenu.Trigger>
      <RContextMenu.Portal>
        <RContextMenu.Content
          collisionPadding={8}
          className={cn(
            floatingSurface,
            floatingMotion,
            menuContent,
            'origin-(--radix-context-menu-content-transform-origin)',
            className,
          )}
        >
          <MenuKindContext value="context">{content}</MenuKindContext>
        </RContextMenu.Content>
      </RContextMenu.Portal>
    </RContextMenu.Root>
  );
}
