import { DropdownMenu as RDropdownMenu } from 'radix-ui';
import type { ReactElement, ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';
import { floatingMotion, floatingSurface, menuContent } from './floating';
import { MenuKindContext } from './menu-parts';

export {
  MenuCheckboxItem,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  type MenuCheckboxItemProps,
  type MenuItemProps,
  type MenuLabelProps,
  type MenuRadioGroupProps,
  type MenuRadioItemProps,
} from './menu-parts';
export { MenuSub, type MenuSubProps } from './MenuSub';

export interface MenuProps {
  /** The element that opens the menu (rendered with `asChild`). */
  trigger: ReactElement;
  /** `MenuItem`, `MenuCheckboxItem`, `MenuRadioGroup`, `MenuSub`, `MenuLabel`, `MenuSeparator`. */
  children: ReactNode;
  side?: 'top' | 'right' | 'bottom' | 'left';
  align?: 'start' | 'center' | 'end';
  sideOffset?: number;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /**
   * Default `false`: the rest of the window is not hidden from assistive technology while the
   * menu is open (see "Menus are not modal" in docs/design-system.md). Pass `true` only to block
   * pointer and scroll outside the menu.
   */
  modal?: boolean;
  /** Classes for the floating list. */
  className?: string;
  /** Alias of `className`. */
  contentClassName?: string;
}

/** Dropdown menu of actions anchored to a trigger. */
export function Menu({
  trigger,
  children,
  side = 'bottom',
  align = 'start',
  sideOffset = 4,
  open,
  defaultOpen,
  onOpenChange,
  modal = false,
  className,
  contentClassName,
}: MenuProps) {
  return (
    <RDropdownMenu.Root
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={onOpenChange}
      modal={modal}
    >
      <RDropdownMenu.Trigger asChild>{trigger}</RDropdownMenu.Trigger>
      <RDropdownMenu.Portal>
        <RDropdownMenu.Content
          side={side}
          align={align}
          sideOffset={sideOffset}
          collisionPadding={8}
          className={cn(
            floatingSurface,
            floatingMotion,
            menuContent,
            'origin-(--radix-dropdown-menu-content-transform-origin)',
            className,
            contentClassName,
          )}
        >
          <MenuKindContext value="dropdown">{children}</MenuKindContext>
        </RDropdownMenu.Content>
      </RDropdownMenu.Portal>
    </RDropdownMenu.Root>
  );
}
