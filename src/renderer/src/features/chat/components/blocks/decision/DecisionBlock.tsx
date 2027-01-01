import { CircleHelp } from 'lucide-react';
import { type ReactNode, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PointerOnlyNotice, useAnswerGate, type PointerPress } from '@/features/computer';
import { PhoneAnswer } from '@/features/phone';
import { translateMessage } from '@/shared/i18n/translate-message';
import { cn } from '@/shared/lib/cn';
import {
  UNDO_WINDOW_MS,
  dropHeldAnswer,
  forgetSentAnswer,
  holdAnswer,
  undoHeldAnswer,
  useAnswerEntry,
} from '@/shared/lib/deferred-answers';
import { keepInSight, useSaysOnScreen } from '../../pending/on-screen';
import { BlockCard } from '../BlockCard';
import { RequestHead } from '../RequestHead';
import type { DecisionBlockData } from '../types';
import { useBlocksT } from '../use-blocks-t';
import { useControlledBlock } from '../use-controlled-block';
import { DecisionOptions } from './DecisionOptions';
import { DecisionRows } from './DecisionRows';
import { DecisionResolved } from './DecisionResolved';
import { localizeDecision } from './localize-decision';

/** How long "Undo" stays after answering (the toast duration). */
export const UNDO_MS = UNDO_WINDOW_MS;

export interface DecisionBlockProps {
  block: DecisionBlockData;
  warning?: ReactNode;
  onChange?: (next: DecisionBlockData) => void;
  /**
   * Answers through the Core: resolves `true` once it took the answer. The first answer wins
   * there, so the answer is held for the undo window and sent when it closes, or when the person
   * leaves (L06 §5.11.1, `holdAnswer`); Undo inside the window cancels the send.
   */
  onAnswer?: (optionId: string, clickAt?: number) => Promise<boolean>;
  /** When the request expires (an approval): the undo window never outlives it. */
  expiresAt?: () => string | null | undefined;
  /** Smaller variant for the request pinned above the composer: no details inset. */
  compact?: boolean;
  /** The smaller variant with its details: they are what the person answers (L23 §5.5, §5.9). */
  facts?: boolean;
}

/** The agent asks before acting. Raised, without a border, while pending; one line once answered. */
export function DecisionBlock({
  block: raw,
  warning,
  onChange,
  onAnswer,
  expiresAt,
  compact,
  facts = !compact,
}: DecisionBlockProps) {
  const { t } = useBlocksT();
  const { t: tChat } = useTranslation('chat');
  // A block the Core projected for an approval carries message keys: translate them here.
  const input = useMemo(
    () => localizeDecision(raw, (key, params) => tChat(key, params ?? {}), translateMessage),
    [raw, tChat],
  );
  const [block, update] = useControlledBlock(input, onChange, Boolean(onAnswer));
  // The pinned card arrives translated. The transcript may still carry Core message keys.
  const warningKey = 'guardrails.detail.nonAtomicHead';
  const warningLabel = translateMessage({ key: warningKey });
  const nonAtomicHead = block.id.startsWith('apr_')
    ? block.details?.find((d) => d.label === warningKey || d.label === warningLabel)
    : undefined;
  const details = facts ? block.details?.filter((detail) => detail !== nonAtomicHead) : undefined;
  const says = details?.filter((detail) => detail.value === '') ?? [];
  const rows = details?.filter((detail) => detail.value !== '') ?? [];
  const [undoable, setUndoable] = useState(false);
  // The option chosen through the Core: shown as answered while held, sent or until the block
  // comes back resolved. Every view of the request (card, transcript) reads the same entry.
  const answer = useAnswerEntry<{ optionId: string }>(block.id);
  const held = answer?.phase === 'held';
  const timer = useRef<number | undefined>(undefined);
  const root = useRef<HTMLDivElement>(null);
  const answers = useRef<HTMLDivElement>(null);
  // A block that answers nothing in the Core (gallery, previews) has no rule to follow.
  const gate = useAnswerGate(block.id, Boolean(onAnswer) && block.resolvedOptionId === undefined);
  const resolved = block.options.find(
    (option) => option.id === (block.resolvedOptionId ?? answer?.value.optionId),
  );

  useEffect(() => () => window.clearTimeout(timer.current), []);
  // Until the Core has the answer the card over the composer has it too, so its line counts as well.
  const watched =
    compact || !onAnswer || block.resolvedOptionId !== undefined ? undefined : block.id;
  useSaysOnScreen(resolved ? root : answers, watched);

  // The Core resolved the request while ours waited (another window, an expiry): show that and
  // say the answer was not sent. Once it is resolved after our answer, the block shows the choice.
  useEffect(() => {
    if (block.resolvedOptionId === undefined) return;
    if (held) dropHeldAnswer(block.id);
    else if (answer?.phase === 'sent') forgetSentAnswer(block.id);
  }, [block.id, block.resolvedOptionId, held, answer?.phase]);

  const choose = (optionId: string, press?: PointerPress) => {
    if (onAnswer) {
      if (answer) return;
      const pressed = gate.press(press);
      if (!pressed) return;
      const { clickAt } = pressed;
      const send = () => (clickAt === undefined ? onAnswer(optionId) : onAnswer(optionId, clickAt));
      holdAnswer(block.id, { optionId }, send, {
        expiresAt: expiresAt?.() ?? block.expiresAt,
      });
      if (!compact) keepInSight(root);
      return;
    }
    update({ ...block, resolvedOptionId: optionId });
    setUndoable(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setUndoable(false), UNDO_MS);
  };

  const undo = () => {
    window.clearTimeout(timer.current);
    setUndoable(false);
    if (onAnswer) {
      undoHeldAnswer(block.id);
    } else {
      const { resolvedOptionId: _answered, ...pending } = block;
      update(pending);
    }
    requestAnimationFrame(() => root.current?.querySelector('button')?.focus());
  };

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (resolved || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
      return;
    const index = Number(event.key) - 1;
    const option = Number.isInteger(index) ? block.options[index] : undefined;
    if (!option) return;
    event.preventDefault();
    choose(option.id);
  });

  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    element.addEventListener('keydown', listener);
    return () => element.removeEventListener('keydown', listener);
  }, []);

  if (resolved) {
    return (
      <div ref={root} className="scroll-my-3">
        {warning}
        <DecisionResolved
          id={block.id}
          title={block.title}
          option={resolved.label}
          danger={resolved.tone === 'danger'}
          onUndo={(onAnswer ? held : undoable) ? undo : undefined}
        />
      </div>
    );
  }

  // What the person agrees to for later is read before the answer, not found in a tooltip.
  const rule = block.id.startsWith('apr_')
    ? block.options.find((option) => option.id === 'always-allow')?.description
    : undefined;
  const note = rule ? (
    <p className={cn('wrap-anywhere text-fg-secondary', compact ? 'text-xs' : 'text-sm')}>{rule}</p>
  ) : undefined;
  const sandboxNotice =
    compact && block.id.startsWith('apr_')
      ? block.details?.find((row) => row.label === tChat('pending.noSandbox'))
      : undefined;
  return (
    <BlockCard
      ref={root}
      // Pinned above the composer, the card around it already has the title and the elevation.
      tone={compact ? 'plain' : 'request'}
      narrow={!compact}
      role="group"
      data-request-card
      aria-label={block.title}
      className={cn(
        'flex flex-col',
        compact ? 'gap-2.5 px-2.5 pt-1 pb-2' : 'gap-3.5 p-4 max-md:gap-3 max-md:p-3',
      )}
    >
      {compact ? (
        <div className="flex flex-col gap-1">
          {warning}
          {block.description ? (
            <p className="line-clamp-2 text-xs text-fg-secondary">{block.description}</p>
          ) : null}
        </div>
      ) : (
        <RequestHead
          icon={<CircleHelp strokeWidth={1.75} />}
          kind={t('decision.needed')}
          title={block.title}
          description={block.description}
        >
          {warning}
        </RequestHead>
      )}
      {nonAtomicHead ? (
        <p className="flex min-w-0 flex-col gap-1 text-sm">
          <span className="font-medium text-warning">{warningLabel}</span>
          <code className="text-xs break-all text-fg">{nonAtomicHead.value}</code>
        </p>
      ) : null}
      {says.map(({ label }) => (
        <p key={label} className={cn('font-medium text-warning', compact ? 'text-xs' : 'text-sm')}>
          {label}
        </p>
      ))}
      <DecisionRows rows={rows} compact={compact} />
      {sandboxNotice ? (
        <p className="flex flex-col gap-1 text-xs">
          <span className="font-medium text-warning">{sandboxNotice.label}</span>
          <span className="text-fg-secondary">{sandboxNotice.value}</span>
        </p>
      ) : null}
      <div ref={answers} data-request={watched} className="flex flex-col gap-2">
        <PhoneAnswer
          approvalId={block.id}
          label={(id) => block.options.find((option) => option.id === id)?.label ?? id}
          note={note}
        >
          <PointerOnlyNotice gate={gate} />
          <DecisionOptions
            options={block.options}
            onChoose={choose}
            pointerOnly={gate.screen && tChat('computer:approval.short')}
            compact={compact}
            approval={block.id.startsWith('apr_')}
            note={note}
          />
        </PhoneAnswer>
      </div>
    </BlockCard>
  );
}
