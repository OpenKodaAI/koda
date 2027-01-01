import { Check, ChevronDown } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import type { ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';
import { Button, type ButtonSize } from './Button';
import { ButtonGroup } from './ButtonGroup';

export interface SplitButtonOption {
  value: string;
  label: string;
  description?: string;
  icon?: ReactNode;
}

export interface SplitButtonProps {
  /** Label of the main action. */
  children: ReactNode;
  onClick?: () => void;
  /** Alternatives offered by the chevron menu. */
  options: SplitButtonOption[];
  onSelect: (value: string) => void;
  /** Shows a check next to the option the main action currently runs. */
  selected?: string;
  /** Accessible name of the chevron button. */
  menuLabel?: string;
  variant?: 'primary' | 'secondary' | 'outline';
  size?: ButtonSize;
  icon?: ReactNode;
  loading?: boolean;
  disabled?: boolean;
  /** Keep the alternatives selectable while the main action awaits confirmation. */
  actionDisabled?: boolean;
  className?: string;
}

/** A main action plus a chevron that opens related alternatives. */
export function SplitButton({
  children,
  onClick,
  options,
  onSelect,
  selected,
  menuLabel = 'More options',
  variant = 'secondary',
  size = 'md',
  icon,
  loading,
  disabled,
  actionDisabled,
  className,
}: SplitButtonProps) {
  return (
    <ButtonGroup className={className}>
      <Button
        variant={variant}
        size={size}
        icon={icon}
        loading={loading}
        disabled={disabled || actionDisabled}
        onClick={onClick}
      >
        {children}
      </Button>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild disabled={disabled || loading}>
          <Button
            variant={variant}
            size={size}
            aria-label={menuLabel}
            className={cn(
              'px-0',
              {
                xs: 'w-control-xs',
                sm: 'w-control-sm',
                md: 'w-control-md',
                lg: 'w-control-lg',
              }[size],
              variant === 'primary' && 'border-l border-accent-fg/15',
            )}
          >
            <ChevronDown strokeWidth={1.75} className="size-3.5" />
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="end"
            sideOffset={4}
            className="z-50 min-w-48 animate-scale-in rounded-lg bg-overlay p-1 shadow-md"
          >
            {options.map((option) => (
              <DropdownMenu.Item
                key={option.value}
                onSelect={() => onSelect(option.value)}
                className="flex min-h-control-sm cursor-default items-start gap-2 rounded-sm px-2 py-1 text-sm text-fg outline-none select-none data-[disabled]:opacity-50 data-[highlighted]:bg-hover [&_svg]:shrink-0 [&_svg:not(.km)]:size-4"
              >
                {option.icon ? <span className="mt-0.5 text-fg-muted">{option.icon}</span> : null}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span>{option.label}</span>
                  {option.description ? (
                    <span className="text-xs text-fg-muted">{option.description}</span>
                  ) : null}
                </span>
                {selected === option.value ? (
                  <Check strokeWidth={1.75} className="mt-0.5 text-fg-secondary" />
                ) : null}
              </DropdownMenu.Item>
            ))}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </ButtonGroup>
  );
}
