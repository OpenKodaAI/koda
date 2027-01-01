import type { ReactNode } from 'react';
import { AnswerBar, Button, Kbd, Tooltip } from '@/design-system/primitives';
import type { PointerPress } from '@/features/computer';
import { cn } from '@/shared/lib/cn';
import { lasts } from '@/shared/lib/lasting-answer';
import type { DecisionBlockData } from '../types';
import { useBlocksT } from '../use-blocks-t';

export interface DecisionOptionsProps {
  options: DecisionBlockData['options'];
  onChoose: (optionId: string, press: PointerPress) => void;
  /** Only the pointer answers now: the text that says why. No key is offered. */
  pointerOnly?: string;
  compact?: boolean;
  /** The options are those of an approval, which the Core named. */
  approval?: boolean;
  /** What the answers that last mean for later. */
  note?: ReactNode;
}

/** Answer buttons: recommended is primary, danger tone is destructive; number keys shown. */
export function DecisionOptions({
  options,
  onChoose,
  pointerOnly,
  compact,
  approval,
  note,
}: DecisionOptionsProps) {
  const { t } = useBlocksT();
  return (
    <AnswerBar
      note={note}
      answers={options.map((option, index) => {
        const variant =
          option.tone === 'danger' ? 'danger' : option.recommended ? 'primary' : 'secondary';
        const button = (
          <Button
            key={option.id}
            size={compact ? 'sm' : 'md'}
            variant={variant}
            onClick={(event) => onChoose(option.id, event.nativeEvent)}
            aria-keyshortcuts={index < 9 && !pointerOnly ? String(index + 1) : undefined}
            aria-description={
              pointerOnly ?? (option.recommended ? t('decision.recommended') : option.description)
            }
            className={cn('group/opt', !pointerOnly && 'pr-1.5 touch:pr-3.5')}
          >
            {option.label}
            {index < 9 && !pointerOnly ? (
              <Kbd
                keys={[String(index + 1)]}
                className={cn(
                  'ml-0.5 opacity-60 group-hover/opt:opacity-100',
                  variant === 'primary' && 'border-accent-fg/25 bg-transparent text-accent-fg',
                )}
              />
            ) : null}
          </Button>
        );
        return {
          id: option.id,
          lead: option.recommended,
          lasting: approval && lasts(option.id),
          button: option.description ? (
            <Tooltip key={option.id} content={option.description}>
              {button}
            </Tooltip>
          ) : (
            button
          ),
        };
      })}
    />
  );
}
