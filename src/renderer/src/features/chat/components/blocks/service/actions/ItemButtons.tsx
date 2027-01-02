import { ArrowUpRight, Bot, Video } from 'lucide-react';
import { Button } from '@/design-system/primitives';
import { linkTarget } from '../../links/link-target';
import { useBlocksT } from '../../use-blocks-t';
import { useServiceCard } from '../service-card';
import { actionIcons, primaryOf } from './action-meta';
import type { ItemActions } from './use-item-actions';

interface ButtonProps {
  title: string;
  actions: ItemActions;
  size: 'xs' | 'sm';
}

/** The call of an event. */
function JoinButton({ url, title, size }: { url: string; title: string; size: 'xs' | 'sm' }) {
  const { t } = useBlocksT();
  return (
    <Button asChild size={size}>
      <a {...linkTarget(url)} aria-label={`${t('service.join')} · ${title}`}>
        <Video strokeWidth={1.75} aria-hidden />
        {t('service.join')}
      </a>
    </Button>
  );
}

/** The one thing that people do most with an item like this. */
function PrimaryButton({ title, actions, size }: ButtonProps) {
  const { t } = useBlocksT();
  const primary = primaryOf(actions.direct);
  if (!primary) return null;
  const Icon = actionIcons[primary];
  const label = t(`service.action.${primary}`);
  return (
    <Button
      size={size}
      icon={<Icon strokeWidth={1.75} />}
      loading={actions.pending === primary}
      disabled={actions.pending !== undefined || actions.asking !== undefined}
      aria-label={`${label} · ${title}`}
      onClick={() => actions.start(primary)}
    >
      {label}
    </Button>
  );
}

/** In a row: a shortcut that shows under the pointer. The menu beside it has the same. */
export function RowButton({ title, actions }: Omit<ButtonProps, 'size'>) {
  return actions.joinUrl ? (
    <JoinButton url={actions.joinUrl} title={title} size="xs" />
  ) : (
    <PrimaryButton title={title} actions={actions} size="xs" />
  );
}

/** Under the only item of a card: what people do most, the page at the service, and one question. */
export function DetailButtons({ title, actions }: Omit<ButtonProps, 'size'>) {
  const { t } = useBlocksT();
  const { service } = useServiceCard();
  const { url, joinUrl, suggestions } = actions;
  const suggestion = suggestions[0];
  return (
    <>
      {joinUrl ? <JoinButton url={joinUrl} title={title} size="sm" /> : null}
      <PrimaryButton title={title} actions={actions} size="sm" />
      {url ? (
        <Button asChild size="sm" variant="ghost">
          <a {...linkTarget(url)} aria-label={`${t('service.open')} · ${title} · ${service}`}>
            {t('service.open')}
            <ArrowUpRight strokeWidth={1.75} aria-hidden />
          </a>
        </Button>
      ) : null}
      {suggestion ? (
        <Button
          size="sm"
          variant="ghost"
          className="max-md:hidden"
          icon={<Bot strokeWidth={1.75} />}
          aria-label={`${suggestion.label} · ${title}`}
          onClick={() => actions.ask(suggestion)}
        >
          {suggestion.label}
        </Button>
      ) : null}
    </>
  );
}
