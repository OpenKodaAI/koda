import { ArrowUpRight, Bot, Ellipsis, Link2, Video } from 'lucide-react';
import { useRef, type Ref } from 'react';
import { IconButton, Menu, MenuItem, MenuSeparator, Spinner } from '@/design-system/primitives';
import { useBlocksT } from '../../use-blocks-t';
import { useServiceCard } from '../service-card';
import { actionIcons, isEnding, primaryOf } from './action-meta';
import type { ItemActions } from './use-item-actions';

export interface ItemMenuProps {
  title: string;
  actions: ItemActions;
  triggerRef: Ref<HTMLButtonElement>;
  /** Buttons beside the menu already open the item and do the first action. */
  beside?: boolean;
}

/** Everything that can be done with an item. Nothing is drawn where there is nothing to do. */
export function ItemMenu({ title, actions, triggerRef, beside = false }: ItemMenuProps) {
  const { t } = useBlocksT();
  const { service } = useServiceCard();
  // The menu gives the focus back to its button when it has closed. What goes elsewhere waits for it.
  const after = useRef<(() => void) | undefined>(undefined);
  const { url, joinUrl, direct, suggestions, pending, asking } = actions;
  if (!url && !joinUrl && direct.length === 0 && suggestions.length === 0) return null;
  const rest = beside ? direct.filter((action) => action !== primaryOf(direct)) : direct;
  const visit = (address: string) => window.open(address, '_blank', 'noopener,noreferrer');
  return (
    <Menu
      align="end"
      trigger={
        <IconButton
          ref={triggerRef}
          size="xs"
          variant="ghost"
          label={t('service.more', { title })}
          // While a field or a question is open there is one thing to do, and it keeps the focus.
          disabled={pending !== undefined || asking !== undefined}
          aria-busy={pending !== undefined || undefined}
          onFocus={() => {
            const run = after.current;
            after.current = undefined;
            run?.();
          }}
        >
          {pending && !beside ? <Spinner size={14} /> : <Ellipsis strokeWidth={1.75} />}
        </IconButton>
      }
    >
      {joinUrl && !beside ? (
        <MenuItem icon={<Video strokeWidth={1.75} />} onSelect={() => visit(joinUrl)}>
          {t('service.join')}
        </MenuItem>
      ) : null}
      {rest.map((action) => {
        const Icon = actionIcons[action];
        return (
          <MenuItem
            key={action}
            icon={<Icon strokeWidth={1.75} />}
            tone={isEnding(action) ? 'danger' : 'default'}
            onSelect={() => actions.start(action)}
          >
            {t(`service.action.${action}`)}
          </MenuItem>
        );
      })}
      {rest.length > 0 && url ? <MenuSeparator /> : null}
      {url && !beside ? (
        <MenuItem icon={<ArrowUpRight strokeWidth={1.75} />} onSelect={() => visit(url)}>
          {t('service.openIn', { service })}
        </MenuItem>
      ) : null}
      {url ? (
        <MenuItem icon={<Link2 strokeWidth={1.75} />} onSelect={actions.copyLink}>
          {t('service.copyLink')}
        </MenuItem>
      ) : null}
      {suggestions.length > 0 && (rest.length > 0 || url) ? <MenuSeparator /> : null}
      {suggestions.map((suggestion) => (
        <MenuItem
          key={suggestion.key}
          icon={<Bot strokeWidth={1.75} />}
          onSelect={() => {
            after.current = () => actions.ask(suggestion);
          }}
        >
          {suggestion.label}
        </MenuItem>
      ))}
    </Menu>
  );
}
