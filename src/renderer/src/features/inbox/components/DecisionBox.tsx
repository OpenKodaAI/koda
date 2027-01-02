import { ApprovalWarning } from '@/features/providers';
import { PointerOnlyNotice, useAnswerGate, type PointerPress } from '@/features/computer';
import { useHostName } from '@/features/hosts';
import { PhoneAnswer } from '@/features/phone';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { AnswerBar, Button, Kbd } from '@/design-system/primitives';
import { toApprovalCard, useQuery, type CoreInboxItem } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { rememberApprovals } from '@/shared/lib/approval-facts';
import { undoHeldAnswer, useAnswerEntry } from '@/shared/lib/deferred-answers';
import { cn } from '@/shared/lib/cn';
import { lasts } from '@/shared/lib/lasting-answer';
import { answer } from '../lib/commands';
import type { DecisionOption, InboxEntry } from '../lib/inbox-view';
import { DecisionAnswered } from './DecisionAnswered';
import { DecisionFacts } from './DecisionFacts';

export interface DecisionBoxProps {
  item: InboxEntry & { decision: NonNullable<CoreInboxItem['decision']> };
}

const PRIMARY: readonly DecisionOption[] = ['allow-once', 'continue', 'extend', 'happened'];

/**
 * Pending decision, styled like the chat decision block: an amber edge, what will happen, options.
 * The question and who asks are the preview's heading and byline, so neither is repeated here.
 */
export function DecisionBox({ item }: DecisionBoxProps) {
  const { t } = useTranslation('inbox');
  const hostName = useHostName();
  const { approvalId, options, resolvedOptionId } = item.decision;
  const steps = (item.detail ?? '').split('\n').filter(Boolean);
  const entry = useAnswerEntry<{ optionId: DecisionOption }>(approvalId);
  const approval = useQuery('approvals.get', { approvalId });
  useEffect(() => {
    // An answer is held no longer than the approval lives (L09 §5.8, L06 §5.11.1).
    if (approval.data) rememberApprovals([approval.data]);
  }, [approval.data]);

  const gate = useAnswerGate(approvalId, resolvedOptionId === undefined);
  const choose = (option: DecisionOption, press: PointerPress) => {
    const pressed = gate.press(press);
    if (pressed) answer(item, option, pressed.clickAt);
  };

  const hostId = approval.data?.hostId;
  const label = (option: DecisionOption) =>
    option === 'always-allow' && hostId
      ? t('decision.option.always-allow-host', { host: hostName(hostId) })
      : t(`decision.option.${option}`);
  // The item leaves the inbox with the answer, so the request says what was chosen elsewhere.
  const chosen = entry?.value.optionId ?? resolvedOptionId ?? approval.data?.answer;
  if (chosen)
    return (
      <DecisionAnswered
        approvalId={approvalId}
        label={label(chosen)}
        onUndo={entry?.phase === 'held' ? () => undoHeldAnswer(approvalId) : undefined}
      />
    );

  if (approval.data && approval.data.state !== 'pending')
    return (
      <p role="status" className="rounded-lg bg-surface px-4 py-3 text-sm text-fg-secondary">
        {t('decision.over')}
      </p>
    );

  const card = approval.data ? toApprovalCard(approval.data, translateMessage) : undefined;
  const rule = card?.rule ? (
    <p className="text-sm wrap-anywhere text-fg-secondary">{card.rule}</p>
  ) : undefined;
  return (
    <section aria-label={t('kinds.decision')} className="rounded-xl bg-raised shadow-float">
      <div className="flex flex-col gap-3 p-4">
        <ApprovalWarning approval={approval.data} />
        {steps.length ? (
          <div>
            <p className="mb-1.5 text-xs font-medium text-fg-muted">{t('decision.willHappen')}</p>
            <ul className="flex flex-col gap-1 text-sm text-fg-secondary">
              {steps.map((step, index) => (
                <li key={index} className="flex gap-2">
                  <span aria-hidden className="mt-2 size-1 shrink-0 rounded-full bg-fg-muted" />
                  <span className="min-w-0 break-words">{step}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {card ? (
          <DecisionFacts card={card} noSandbox={approval.data?.details.noSandbox === true} />
        ) : null}
        <PhoneAnswer
          approvalId={approvalId}
          label={(option) => label(option as DecisionOption)}
          note={rule}
        >
          {options.length ? (
            <>
              <PointerOnlyNotice gate={gate} />
              <AnswerBar
                note={rule}
                answers={options.map((option, index) => {
                  const primary = PRIMARY.includes(option);
                  const button = (
                    <Button
                      key={option}
                      variant={primary ? 'primary' : 'secondary'}
                      aria-keyshortcuts={gate.screen ? undefined : String(index + 1)}
                      aria-description={gate.screen && t('computer:approval.short')}
                      onClick={(event) => choose(option, event.nativeEvent)}
                    >
                      {label(option)}
                      {gate.screen ? null : (
                        <Kbd
                          keys={[String(index + 1)]}
                          className={cn(
                            primary && 'border-accent-fg/30 bg-transparent text-accent-fg/70',
                          )}
                        />
                      )}
                    </Button>
                  );
                  return { id: option, lead: primary, lasting: lasts(option), button };
                })}
              />
            </>
          ) : (
            <p className="text-sm text-fg-muted">{t('decision.elsewhere')}</p>
          )}
        </PhoneAnswer>
      </div>
    </section>
  );
}
