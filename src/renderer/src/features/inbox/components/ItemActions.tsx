import { ArrowUpRight, CircleCheck } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Button } from '@/design-system/primitives';
import { translateMessage } from '@/shared/i18n/translate-message';
import { commandOf, routeOf, setRead, type Refusal } from '../lib/commands';
import type { InboxAction, InboxEntry } from '../lib/inbox-view';
import { openLabelKey } from '../lib/open-label';

export interface ItemActionsProps {
  item: InboxEntry;
  onOpen: () => void;
}

const DANGER: readonly InboxAction['id'][] = ['discard-all', 'discard'];

/**
 * The actions the Core offers for an item (L25 §5.2.1), its own command each. One the client
 * cannot run is left out; Open is always there.
 */
export function ItemActions({ item, onOpen }: ItemActionsProps) {
  const { t } = useTranslation('inbox');
  const navigate = useNavigate();
  const [busy, setBusy] = useState<InboxAction['id']>();
  const [done, setDone] = useState<InboxAction>();
  const [refused, setRefused] = useState<Refusal>();

  const run = async (action: InboxAction, command: () => Promise<boolean | Refusal>) => {
    setBusy(action.id);
    setRefused(undefined);
    const answer = await command();
    setBusy(undefined);
    if (answer !== true) {
      if (answer) setRefused(answer);
      return;
    }
    setDone(action);
    if (item.kind !== 'decision') void setRead(item.id, true);
  };
  const actions = (item.actions ?? []).flatMap((action) => {
    const command = commandOf(item, action.id);
    if (command) return [{ action, onClick: () => void run(action, command) }];
    const route = routeOf(item, action.id);
    // Open and Review go where the item goes; that button is below.
    return route && route !== item.href ? [{ action, onClick: () => void navigate(route) }] : [];
  });

  return (
    <div className="flex flex-col gap-3">
      {done ? (
        <p role="status" className="flex items-center gap-2 text-sm text-fg-secondary">
          <CircleCheck strokeWidth={1.75} className="size-4 text-success" />
          {t('actions.done', { action: translateMessage({ key: done.labelKey }) })}
        </p>
      ) : null}
      {refused ? (
        <p role="alert" className="text-sm text-danger">
          {translateMessage(refused)}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {(done ? [] : actions).map(({ action, onClick }, index) => (
          <Button
            key={action.id}
            variant={DANGER.includes(action.id) ? 'danger' : index === 0 ? 'primary' : 'secondary'}
            loading={busy === action.id}
            disabled={busy !== undefined}
            onClick={onClick}
          >
            {translateMessage({ key: action.labelKey })}
          </Button>
        ))}
        <Button
          variant={actions.length || item.decision ? 'ghost' : 'primary'}
          iconRight={<ArrowUpRight strokeWidth={1.75} />}
          onClick={onOpen}
        >
          {t(item.kind === 'mention' ? 'preview.reply' : openLabelKey(item.href))}
        </Button>
      </div>
    </div>
  );
}
