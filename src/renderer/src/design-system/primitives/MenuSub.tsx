import { ChevronRight } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useNarrowWindow } from '@/shared/hooks/use-window-width';
import { cn } from '@/shared/lib/cn';
import { floatingMotion, floatingSurface, menuContent } from './floating';
import { iconSlot, itemBase, useParts } from './menu-parts';

export interface MenuSubProps {
  label: ReactNode;
  icon?: ReactNode;
  children: ReactNode;
  disabled?: boolean;
}

/**
 * Nested menu opened from a row with a chevron. A narrow window has no room beside the menu: there
 * the items open under the row, in the menu itself.
 */
export function MenuSub(props: MenuSubProps) {
  return useNarrowWindow() ? <SubBelow {...props} /> : <SubBeside {...props} />;
}

function Row({ icon, label, open }: Pick<MenuSubProps, 'icon' | 'label'> & { open?: boolean }) {
  return (
    <>
      {icon ? <span className={iconSlot}>{icon}</span> : null}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <ChevronRight
        strokeWidth={1.75}
        className={cn(
          'ml-4 size-3.5 text-fg-muted transition-transform duration-(--duration-base)',
          open && 'rotate-90',
        )}
      />
    </>
  );
}

function SubBelow({ label, icon, children, disabled }: MenuSubProps) {
  const P = useParts();
  const [open, setOpen] = useState(false);
  return (
    <>
      <P.Item
        disabled={disabled}
        aria-expanded={open}
        onSelect={(event) => {
          event.preventDefault();
          setOpen(!open);
        }}
        className={itemBase}
      >
        <Row icon={icon} label={label} open={open} />
      </P.Item>
      {open ? <P.Group className={cn(icon && 'pl-6.5')}>{children}</P.Group> : null}
    </>
  );
}

function SubBeside({ label, icon, children, disabled }: MenuSubProps) {
  const P = useParts();
  return (
    <P.Sub>
      <P.SubTrigger disabled={disabled} className={cn(itemBase, 'data-[state=open]:bg-hover')}>
        <Row icon={icon} label={label} />
      </P.SubTrigger>
      <P.Portal>
        <P.SubContent
          sideOffset={6}
          alignOffset={-4}
          collisionPadding={8}
          className={cn(
            floatingSurface,
            floatingMotion,
            menuContent,
            'origin-(--radix-popper-transform-origin)',
          )}
        >
          {children}
        </P.SubContent>
      </P.Portal>
    </P.Sub>
  );
}
