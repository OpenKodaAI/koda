import { useId, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Button, ConfirmDialog, Textarea } from '@/design-system/primitives';
import { SERVICE_ACTION_TEXT_MAX } from '@/services/service-cards';
import { useBlocksT } from '../../use-blocks-t';
import { useServiceCard } from '../service-card';
import { isEnding, needsText, type ServiceAction } from './action-meta';
import type { ItemActions } from './use-item-actions';

interface WriteProps {
  action: ServiceAction;
  title: string;
  actions: ItemActions;
}

/** The words of the person, sent with their own account. */
function Write({ action, title, actions }: WriteProps) {
  const { t } = useBlocksT();
  const { service } = useServiceCard();
  const hint = useId();
  const [text, setText] = useState('');
  const busy = actions.pending !== undefined;
  const words = text.trim();
  const send = () => {
    if (words && !busy) void actions.run(action, words);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    send();
  };
  const keys = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && !busy) actions.stopAsking();
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    send();
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-2 pt-1">
      <Textarea
        autoFocus
        minRows={2}
        maxRows={10}
        maxLength={SERVICE_ACTION_TEXT_MAX}
        value={text}
        disabled={busy}
        aria-label={`${t(`service.write.${action}`)} · ${title}`}
        aria-describedby={hint}
        placeholder={t(`service.write.${action}`)}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={keys}
      />
      <div className="flex flex-wrap items-center gap-1.5">
        <p id={hint} className="min-w-0 flex-1 basis-40 text-xs text-fg-muted">
          {t('service.write.hint', { service })}
        </p>
        <Button size="sm" variant="ghost" disabled={busy} onClick={actions.stopAsking}>
          {t('common:actions.cancel')}
        </Button>
        <Button size="sm" type="submit" loading={busy} disabled={!words}>
          {t('service.write.send')}
        </Button>
      </div>
    </form>
  );
}

export interface ItemQuestionProps {
  title: string;
  actions: ItemActions;
}

/** What an action needs before it runs: words in the card, or a yes in a dialog. */
export function ItemQuestion({ title, actions }: ItemQuestionProps) {
  const { t } = useBlocksT();
  const { service } = useServiceCard();
  const { asking } = actions;
  const writes = asking !== undefined && needsText(asking);
  // The dialog keeps its words while it closes.
  const [last, setLast] = useState<ServiceAction>();
  if (asking && !writes && asking !== last) setLast(asking);
  const shown = asking && !writes ? asking : last;
  return (
    <>
      {writes ? <Write key={asking} action={asking} title={title} actions={actions} /> : null}
      {shown ? (
        <ConfirmDialog
          open={asking === shown}
          onOpenChange={(open) => {
            if (!open) actions.stopAsking();
          }}
          title={t(`service.confirm.${shown}`, { title })}
          description={t('service.confirm.effect', { service })}
          confirmLabel={t(`service.action.${shown}`)}
          cancelLabel={t('common:actions.cancel')}
          tone={isEnding(shown) ? 'danger' : 'neutral'}
          onConfirm={() => actions.run(shown)}
        />
      ) : null}
    </>
  );
}
