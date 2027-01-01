import { ApprovalWarning } from '@/features/providers';
import { useAnswerGate } from '@/features/computer';
import { translateMessage } from '@/shared/i18n/translate-message';
import { motion } from 'motion/react';
import { useEffect, useMemo, useRef, useState, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { SkillApprovalReview } from '@/features/agents';
import { AgentAvatar } from '@/design-system/mascots';
import { fadeUp, useVariants } from '@/design-system/motion';
import { Button } from '@/design-system/primitives';
import { ON_THIS_COMPUTER } from '@/services';
import { approvalFacts } from '@/shared/lib/approval-facts';
import { useAnswerEntries } from '@/shared/lib/deferred-answers';
import { useReducedMotion } from '@/shared/preferences';
import { cn } from '@/shared/lib/cn';
import {
  answerDecision,
  canAnswer,
  canUndo,
  cancelOf,
  deferDecision,
  revealMessage,
  revealRequest,
  submitForm,
} from '../model';
import { DecisionBlock, FormBlock } from '../blocks';
import { useChat } from '../chat-context';
import { composerInputId } from '../composer/Composer';
import { useNarrowWindow } from '@/shared/hooks/use-window-width';
import { useIsOnScreen } from './on-screen';
import { Expiry, PendingAnnouncer } from './PendingExpiry';
import { PendingPager } from './PendingPager';
import { usePendingRequests } from './use-pending-requests';

export interface PendingRequestCardProps {
  ref?: Ref<HTMLDivElement>;
}

/**
 * Unanswered decisions and forms, one at a time, as a single row that floats over the composer. The
 * full request stays in the conversation; it opens here only on demand.
 */
export function PendingRequestCard({ ref }: PendingRequestCardProps) {
  const { t } = useTranslation('chat');
  const { conversation, agentById } = useChat();
  const reduced = useReducedMotion();
  const variants = useVariants(fadeUp);
  const all = usePendingRequests();
  // An answer on its way (sent or sending) leaves the card; one still inside the undo window stays,
  // answered, with its Undo, until it goes to the Core.
  const answers = useAnswerEntries();
  const pending = useMemo(
    () => all.filter((item) => (answers[item.block.id]?.phase ?? 'held') === 'held'),
    [all, answers],
  );
  const [cursor, setCursor] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const index = Math.min(cursor, Math.max(0, pending.length - 1));
  const current = pending[index];
  const local = useRef<HTMLDivElement | null>(null);

  const { screen } = useAnswerGate(current?.block.id);
  // A phone asks in one place: where the request stands in the conversation. The card leads there.
  const narrow = useNarrowWindow();
  const inSight = useIsOnScreen(current?.block.id);

  const decide = (optionId: string, clickAt?: number) =>
    current ? answerDecision(current.block.id, optionId, clickAt) : Promise.resolve(false);
  const submit = (values: Parameters<typeof submitForm>[1]) =>
    current ? submitForm(current.block.id, values) : Promise.resolve(false);

  useEffect(() => {
    const element = local.current;
    if (!element || !current) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (event.defaultPrevented || target.closest('input, textarea, select, [contenteditable]'))
        return;
      const block = current.block;
      const digit = Number(event.key);
      if (
        block.type === 'decision' &&
        Number.isInteger(digit) &&
        digit >= 1 &&
        digit <= block.options.length
      ) {
        event.preventDefault();
        const option = block.options[digit - 1];
        // Only the pointer answers while an agent has the screen: the open card says why.
        if (screen) setOpen(current.key);
        else if (option && !answers[block.id]) deferDecision(block.id, option.id, block.expiresAt);
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        setCursor(
          (c) => (c + (event.key === 'ArrowRight' ? 1 : -1) + pending.length) % pending.length,
        );
      } else if (event.key === 'Escape') {
        document.getElementById(composerInputId(conversation.id))?.focus();
      }
    };
    element.addEventListener('keydown', onKeyDown);
    return () => element.removeEventListener('keydown', onKeyDown);
  });

  if (!current || (narrow && inSight)) return null;
  const agent = agentById(current.agentId);
  const name = agent?.name ?? conversation.title;
  const label =
    current.block.type === 'decision'
      ? t('pending.decision', { name })
      : t('pending.form', { name });

  const setRefs = (node: HTMLDivElement | null) => {
    local.current = node;
    if (typeof ref === 'function') ref(node);
    else if (ref) ref.current = node;
  };

  // A held answer opens the card so its Undo is in reach.
  const expanded = open === current.key || answers[current.block.id]?.phase === 'held';
  const fields = current.block.type === 'form' ? current.block.fields : [];
  const elsewhere = !ON_THIS_COMPUTER && fields.some((field) => field.kind === 'secret');
  const answerLabel = elsewhere
    ? t('common:actions.open')
    : current.block.type === 'form' && !narrow
      ? t('pending.fillIn', { count: fields.length })
      : t('pending.answer');

  return (
    <motion.div
      ref={setRefs}
      tabIndex={-1}
      variants={variants}
      initial="hidden"
      animate="visible"
      exit="exit"
      role="region"
      aria-label={label}
      className="flex flex-col rounded-2xl bg-raised shadow-float outline-none focus-visible:ring-3 focus-visible:ring-hover"
    >
      <div className="flex min-h-12 items-center gap-2.5 py-1.5 pr-2 pl-2.5">
        {agent ? (
          <AgentAvatar agent={agent} mood="waiting" size="sm" label={null} animated={false} />
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col">
          {/* The question is the way to where it was asked. */}
          <button
            type="button"
            title={current.messageId ? t('pending.show') : undefined}
            disabled={!current.messageId}
            onClick={() => current.messageId && revealMessage(current.messageId, reduced)}
            className={cn(
              'max-w-full self-start rounded-sm text-left text-sm font-medium text-fg outline-none',
              'focus-visible:ring-2 focus-visible:ring-ring enabled:hover:underline enabled:hover:underline-offset-4',
              expanded ? 'wrap-anywhere' : 'truncate',
            )}
          >
            {current.block.id.startsWith('eli_')
              ? translateMessage({ key: current.block.title })
              : current.block.title}
          </button>
          <ApprovalWarning approval={current.approval?.source} />
          <span className="truncate text-xs text-fg-muted">
            {narrow ? t('pending.needsYou') : label}
            {current.block.expiresAt ? <Expiry expiresAt={current.block.expiresAt} /> : null}
          </span>
        </div>
        <PendingPager index={index} total={pending.length} onGo={setCursor} next={narrow} />
        <Button
          size="sm"
          variant={expanded ? 'secondary' : 'primary'}
          aria-expanded={expanded}
          onClick={() => {
            const toggle = () => setOpen(expanded ? null : current.key);
            if (narrow && !expanded)
              revealRequest(current.messageId, current.block.id, toggle, reduced);
            else toggle();
          }}
        >
          {expanded ? t('pending.hide') : answerLabel}
        </Button>
      </div>
      <PendingAnnouncer
        expiresAt={current.block.expiresAt ?? null}
        held={answers[current.block.id]?.phase === 'held'}
      />
      {expanded ? (
        <div
          key={current.key}
          className="max-h-[min(40vh,24rem)] overflow-y-auto overscroll-contain px-1.5 pb-1.5"
        >
          {current.approval?.skillId && (
            <SkillApprovalReview id={current.approval.skillId} approvalId={current.approval.id} />
          )}
          {current.block.type === 'decision' ? (
            <DecisionBlock
              block={current.block}
              onAnswer={decide}
              expiresAt={() =>
                current.approval?.expiresAt ?? approvalFacts(current.block.id)?.expiresAt
              }
              compact
              facts={current.approval?.about !== undefined}
            />
          ) : (
            <FormBlock
              block={current.block}
              onSubmit={submit}
              onCancel={cancelOf(current.block.id)}
              undoable={canUndo(current.block.id)}
              unavailable={!canAnswer(current.block.id)}
              expiresAt={() => approvalFacts(current.block.id)?.expiresAt}
              compact
            />
          )}
        </div>
      ) : null}
    </motion.div>
  );
}
