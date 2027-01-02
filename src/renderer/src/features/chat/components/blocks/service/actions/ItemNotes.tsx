import { Check } from 'lucide-react';
import type { Ref } from 'react';
import { translateMessage } from '@/shared/i18n/translate-message';
import { Timestamp } from '@/design-system/primitives';
import type { ServiceItem } from '@/domain';
import { useBlocksT } from '../../use-blocks-t';
import type { ItemActions } from './use-item-actions';

export interface ItemNotesProps {
  item: ServiceItem;
  actions: ItemActions;
  ref: Ref<HTMLDivElement>;
}

/** Under an item: what the person did with it, and why the last attempt failed. */
export function ItemNotes({ item, actions, ref }: ItemNotesProps) {
  const { t } = useBlocksT();
  const { done } = item;
  const { error, pending } = actions;
  return (
    // Always there, so a screen reader hears what arrives in it.
    <div ref={ref} role="status" tabIndex={-1} className="outline-none empty:hidden">
      {done ? (
        <p className="flex items-center gap-1.5 pt-0.5 text-xs text-fg-secondary">
          <Check strokeWidth={2} aria-hidden className="size-3.5 shrink-0 text-success" />
          <span>{t(`service.done.${done.action}`)}</span>
          <Timestamp date={done.at} />
        </p>
      ) : null}
      {error && !pending ? (
        <p className="pt-0.5 text-xs text-danger">{translateMessage(error)}</p>
      ) : null}
    </div>
  );
}
