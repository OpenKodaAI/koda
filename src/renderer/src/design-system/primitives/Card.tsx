import type { HTMLAttributes, Ref } from 'react';
import { cn } from '@/shared/lib/cn';
import { textStyles } from './Text';

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  /** Hover feedback for clickable cards. */
  interactive?: boolean;
  /**
   * `outline` (default): hairline border on the surface. `flat`: surface fill, no border, for
   * cards inside a bordered panel. `ghost`: no fill or border, just the padding and layout.
   */
  variant?: 'outline' | 'flat' | 'ghost';
  ref?: Ref<HTMLDivElement>;
}

/** Surface for grouped content. No shadow; never nest an outlined card in another. */
export function Card({ interactive = false, variant = 'outline', className, ...props }: CardProps) {
  return (
    <div
      className={cn(
        'flex flex-col rounded-lg',
        variant === 'outline' && 'border border-line bg-surface',
        variant === 'flat' && 'bg-surface',
        interactive &&
          'transition-[background-color,border-color] duration-(--duration-fast) ease-out hover:bg-hover',
        interactive && variant === 'outline' && 'hover:border-line-strong',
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
