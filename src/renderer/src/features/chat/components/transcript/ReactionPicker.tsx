import { SmilePlus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { IconButton, Popover, PopoverClose } from '@/design-system/primitives';

export const quickReactions = ['👍', '❤️', '🎉', '🙌', '👀', '✅', '🚀', '😂'];

export interface ReactionPickerProps {
  onPick: (emoji: string) => void;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
}

/** Toolbar button opening a small row of quick reactions. */
export function ReactionPicker({ onPick, onOpenChange, disabled }: ReactionPickerProps) {
  const { t } = useTranslation('chat');
  return (
    <Popover
      side="top"
      align="end"
      onOpenChange={onOpenChange}
      className="flex gap-0.5 p-1"
      trigger={
        <IconButton label={t('toolbar.react')} size="xs" disabled={disabled}>
          <SmilePlus strokeWidth={1.75} />
        </IconButton>
      }
    >
      {quickReactions.map((emoji) => (
        <PopoverClose asChild key={emoji}>
          <button
            type="button"
            aria-label={t('reactions.add', { emoji })}
            onClick={() => onPick(emoji)}
            className="flex size-8 items-center justify-center rounded-md text-base transition-transform duration-(--duration-fast) hover:scale-110 hover:bg-hover active:scale-95"
          >
            {emoji}
          </button>
        </PopoverClose>
      ))}
    </Popover>
  );
}
