import { useState } from 'react';
import { toast } from '@/design-system/primitives';
import type { MessageRef, ServiceItem } from '@/domain';
import { useCommand } from '@/services';
import { useBlocksT } from '../../use-blocks-t';
import { isGone, useServiceCard } from '../service-card';
import { needsConfirm, needsText, type ServiceAction } from './action-meta';
import { suggestionsFor, type Suggestion } from './suggestions';

/** What the person can do with an item, and how far the last of it is. */
export interface ItemActions {
  /** Done by the Core with the account of the person. */
  direct: readonly ServiceAction[];
  /** Words for the agent, which go into the composer. */
  suggestions: Suggestion[];
  url?: string;
  /** The call of an event. */
  joinUrl?: string;
  /** The action that runs now. */
  pending?: ServiceAction;
  error?: MessageRef;
  /** The action that waits for words, or for a yes. */
  asking?: ServiceAction;
  start: (action: ServiceAction) => void;
  run: (action: ServiceAction, text?: string) => Promise<void>;
  stopAsking: () => void;
  ask: (suggestion: Suggestion) => void;
  copyLink: () => void;
}

export function useItemActions(item: ServiceItem): ItemActions {
  const { t } = useBlocksT();
  const card = useServiceCard();
  const { messageId, index, compose } = card;
  const command = useCommand('integrations.act', { failNotice: false });
  const [running, setRunning] = useState<ServiceAction>();
  const [asking, setAsking] = useState<ServiceAction>();
  const gone = isGone(card, item);
  const { ref, url } = item;
  // Without an id, or in a card that is not in a message, the Core cannot know what is meant.
  const acts = !gone && compose && messageId && index !== undefined && ref;
  const made = item.progress === undefined || item.progress >= 100;

  const run = async (action: ServiceAction, text?: string) => {
    if (!acts || running) return;
    setRunning(action);
    const done = await command.run({
      messageId: messageId as `msg_${string}`,
      block: index,
      ref,
      action,
      ...(text === undefined ? {} : { text }),
    });
    setRunning(undefined);
    if (done) setAsking(undefined);
  };

  return {
    direct: acts ? (item.actions ?? []) : [],
    suggestions: !gone && compose && made ? suggestionsFor(item, card.service, t) : [],
    url: gone ? undefined : url,
    joinUrl: gone ? undefined : item.joinUrl,
    pending: running,
    error: command.error?.messageRef,
    asking,
    start: (action) => {
      if (needsText(action) || needsConfirm(action)) setAsking(action);
      else void run(action);
    },
    run,
    stopAsking: () => setAsking(undefined),
    ask: ({ text }) => compose?.(text),
    copyLink: () => {
      if (!url) return;
      void navigator.clipboard?.writeText(url).catch(() => undefined);
      toast({ title: t('service.linkCopied'), duration: 1800 });
    },
  };
}
