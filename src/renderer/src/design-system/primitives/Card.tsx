import type { HTMLAttributes, Ref } from 'react';
import { cn } from '@/shared/lib/cn';
import { textStyles } from './Text';

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  /** Hover feedback for clickable cards. */
  interactive?: boolean;
  /**
   * `outline` (default): an object, a quiet fill on the page. `flat`: one step lighter, for a card
   * that lies on another surface. `ghost`: no fill, just the padding and layout.
   */
  variant?: 'outline' | 'flat' | 'ghost';
  ref?: Ref<HTMLDivElement>;
}

/** An object on the page: no line around it, no shadow. Never one inside another. */
export function Card({ interactive = false, variant = 'outline', className, ...props }: CardProps) {
  return (
    <div
      className={cn(
        'flex flex-col rounded-xl',
        variant === 'outline' && 'bg-surface',
        variant === 'flat' && 'bg-raised',
        interactive &&
          'transition-[background-color,scale] duration-(--duration-press) ease-press hover:bg-raised active:scale-[0.99]',
        className,
      )}
      {...props}
    />
  );
}

/** Title row; put actions on the right as a second child. */
export function CardHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn('flex items-start justify-between gap-3 px-4 pt-4 [&+*]:pt-3', className)}
      {...props}
    />
  );
}

export function CardTitle({ className, children, ...props }: HTMLAttributes<HTMLHeadingElement>) {
  return (
    <h3 className={cn(textStyles.title, className)} {...props}>
      {children}
    </h3>
  );
}

export function CardDescription({ className, ...props }: HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn(textStyles.secondary, className)} {...props} />;
}

export function CardBody({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('flex-1 p-4', className)} {...props} />;
}

/** Actions at the bottom. No divider: spacing separates it from the body. */
export function CardFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn('flex items-center justify-end gap-2 px-4 pb-4', className)} {...props} />
  );
}
