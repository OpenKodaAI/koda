import { translateMessage } from '@/shared/i18n/translate-message';
import { ClipboardList, Lock } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/design-system/primitives';
import { ON_THIS_COMPUTER } from '@/services';
import { cn } from '@/shared/lib/cn';
import {
  dropHeldAnswer,
  forgetSentAnswer,
  holdAnswer,
  undoHeldAnswer,
  useAnswerEntry,
} from '@/shared/lib/deferred-answers';
import { keepInSight, useSaysOnScreen } from '../../pending/on-screen';
import { BlockCard } from '../BlockCard';
import { RequestHead } from '../RequestHead';
import type { FormBlockData } from '../types';
import { useBlocksT } from '../use-blocks-t';
import { useControlledBlock } from '../use-controlled-block';
import { FormField } from './FormField';
import { FormSummary } from './FormSummary';
import { SecureOrigin } from './SecureOrigin';
import {
  initialValues,
  validateForm,
  withoutSecrets,
  type FieldValue,
  type FormErrors,
  type FormValues,
} from './form-values';

export interface FormBlockProps {
  block: FormBlockData;
  onChange?: (next: FormBlockData) => void;
  /**
   * Sends the answers to the Core: resolves `true` once it took them (L06 §5.11.1). The values
   * leave through this call only. The first answer wins in the Core, so an `undoable` form holds
   * its answer for the undo window (Edit inside the window cancels the send); one that is not
   * (a Secure Form, a secret field) sends at once and cannot be edited.
   */
  onSubmit?: (values: Record<string, string | number | boolean | string[]>) => Promise<boolean>;
  /** Ends the request without an answer; absent when only an answer or a stop ends it. */
  onCancel?: () => Promise<boolean>;
  /** True for a form whose answer may wait for the undo window: never one that carries a secret. */
  undoable?: boolean;
  /** The Core takes no answer for this request yet: the form is shown, not sendable. */
  unavailable?: boolean;
  /** When the request expires (`ask_user`, L08): its undo window never outlives it (L06 §5.11.1). */
  expiresAt?: () => string | null | undefined;
  /** Tighter variant for the request pinned above the composer. */
  compact?: boolean;
}

/** The answers as the Core takes them: no empty entries. */
function answersOf(values: FormValues, fields: FormBlockData['fields'], elicitation: boolean) {
  const answers: Record<string, string | number | boolean | string[]> = {};
  for (const [id, value] of Object.entries(values)) {
    if (value === undefined || value === '') continue;
    const field = fields.find((f) => f.id === id);
    if (
      elicitation &&
      field?.kind === 'checkbox' &&
      !field.required &&
      Array.isArray(value) &&
      value.length === 0
    )
      continue;
    const dateTime = field?.kind === 'date' && field.dateTime;
    answers[id] = dateTime && typeof value === 'string' ? new Date(value).toISOString() : value;
  }
  return answers;
}

/** The agent asks for structured input. Validates on submit; then shows a read-only summary. */
export function FormBlock({
  block: input,
  onChange,
  onSubmit,
  onCancel,
  undoable,
  unavailable,
  expiresAt,
  compact,
}: FormBlockProps) {
  const { t } = useBlocksT();
  const [raw, update] = useControlledBlock(input, onChange, Boolean(onSubmit));
  const elicitation = raw.id.startsWith('eli_');
  const block = elicitation
    ? {
        ...raw,
        title: translateMessage({ key: raw.title }),
        submitLabel: translateMessage({ key: raw.submitLabel }),
      }
    : raw;
  const [values, setValues] = useState(() => initialValues(block.fields));
  const [errors, setErrors] = useState<FormErrors>({});
  const [sending, setSending] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [sent, setSent] = useState(false);
  const secret = block.fields.some((field) => field.kind === 'secret');
  // A secret typed on a phone would cross the relay: it is entered on the computer (L03 §4.2).
  const elsewhere = secret && Boolean(onSubmit) && !ON_THIS_COMPUTER;
  // A secret is never held in renderer state: such a form answers at once.
  const deferred = Boolean(onSubmit) && Boolean(undoable) && !secret;
  const answer = useAnswerEntry<{ values: FormValues }>(deferred ? block.id : '');
  const held = answer?.phase === 'held';
  const form = useRef<HTMLFormElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  const watched = compact || block.submitted || !onSubmit ? undefined : block.id;
  useSaysOnScreen(sent || answer ? summary : form, watched);
  const fieldId = (id: string) => `${block.id}-${id}`;

  // The Core resolved the request while ours waited (another window, an expiry): show that and
  // say the answer was not sent. Once it is resolved after our answer, the block shows it.
  useEffect(() => {
    if (!block.submitted) return;
    if (held) dropHeldAnswer(block.id);
    else if (answer?.phase === 'sent') forgetSentAnswer(block.id);
  }, [block.id, block.submitted, held, answer?.phase]);

  const change = (id: string, value: FieldValue) => {
    setValues((current) => ({ ...current, [id]: value }));
    if (errors[id]) setErrors(({ [id]: _fixed, ...rest }) => rest);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (elsewhere) return;
    const found = validateForm(block.fields, values);
    setErrors(found);
    const first = block.fields.find((field) => found[field.id]);
    if (first) {
      const element = document.getElementById(fieldId(first.id));
      (element?.matches('fieldset') ? element.querySelector('button') : element)?.focus();
      return;
    }
    if (!onSubmit) {
      update({ ...block, submitted: true });
      return;
    }
    if (sending || unavailable || answer) return;
    if (deferred) {
      holdAnswer(
        block.id,
        { values },
        () => onSubmit(answersOf(values, block.fields, elicitation)),
        {
          expiresAt: expiresAt?.() ?? block.expiresAt,
        },
      );
      if (!compact) keepInSight(summary);
      return;
    }
    setSending(true);
    void onSubmit(answersOf(values, block.fields, elicitation)).then((accepted) => {
      setSending(false);
      if (!accepted) return;
      // A secret is typed once: it is gone from this form as soon as the Core has it.
      setValues((current) => (elicitation ? {} : withoutSecrets(block.fields, current)));
      setSent(true);
    });
  };

  const edit = () => {
    if (!onSubmit) {
      update({ ...block, submitted: false });
      return;
    }
    // Back to the form with what was typed; the answer never left.
    if (answer && undoHeldAnswer(block.id))
      setValues((current) => ({ ...current, ...answer.value.values }));
  };

  if (block.submitted || sent || answer) {
    return (
      <div ref={summary} className="scroll-my-3">
        <FormSummary
          title={block.title}
          fields={elicitation ? [] : block.fields}
          values={answer ? { ...values, ...answer.value.values } : values}
          compact={compact}
          onEdit={onSubmit ? (held ? edit : undefined) : edit}
        />
      </div>
    );
  }

  const cancel = () => {
    if (!onCancel || cancelling) return;
    setCancelling(true);
    // Once the Core took it, the block arrives closed and takes the place of this form.
    void onCancel().then((ended) => {
      if (!ended) setCancelling(false);
    });
  };

  const errorCount = Object.keys(errors).length;

  return (
    <BlockCard tone={compact ? 'plain' : 'request'} narrow={!compact} data-request-card>
      <form
        ref={form}
        data-request={watched}
        noValidate
        onSubmit={submit}
        aria-label={block.title}
        className="flex flex-col"
      >
        <div
          className={cn(
            'flex flex-col gap-1',
            compact ? 'px-2.5 pt-1' : 'px-4 pt-4 max-md:px-3 max-md:pt-3',
          )}
        >
          {compact ? (
            block.description ? (
              <p className="text-sm text-fg-secondary">{block.description}</p>
            ) : null
          ) : (
            <RequestHead
              icon={<ClipboardList strokeWidth={1.75} />}
              kind={t('form.needed')}
              title={block.title}
              description={block.description}
            />
          )}
          {block.targetOrigin ? (
            <SecureOrigin origin={block.targetOrigin} agentId={block.requestingAgentId} />
          ) : null}
        </div>
        <div
          className={cn(
            'flex flex-col',
            compact ? 'gap-3 px-2.5 py-2' : 'gap-4 p-4 max-md:gap-3 max-md:p-3',
          )}
        >
          {elsewhere ? (
            <p className="text-sm text-fg">{t('form.onComputer')}</p>
          ) : (
            block.fields.map((field) => (
              <FormField
                key={field.id}
                field={field}
                id={fieldId(field.id)}
                value={values[field.id]}
                error={errors[field.id] ? t('form.required') : undefined}
                onChange={(value) => change(field.id, value)}
              />
            ))
          )}
        </div>
        <div
          className={cn(
            'flex flex-wrap items-center justify-end gap-2 phone:[&>button]:h-control-lg phone:[&>button]:flex-1 [&>p]:w-full',
            compact ? 'px-2.5 pb-2' : 'px-4 pb-4 max-md:px-3 max-md:pb-3',
          )}
        >
          {errorCount > 0 ? (
            <p className="mr-auto text-xs text-danger" aria-live="polite">
              {t('form.fixErrors', { count: errorCount })}
            </p>
          ) : null}
          {unavailable ? (
            <p className="mr-auto text-xs text-fg-muted">{t('common:coming_soon')}</p>
          ) : null}
          {onCancel ? (
            <Button variant="secondary" loading={cancelling} disabled={sending} onClick={cancel}>
              {t('common:actions.cancel')}
            </Button>
          ) : null}
          {elsewhere ? null : (
            <Button
              type="submit"
              variant="primary"
              loading={sending}
              disabled={unavailable || cancelling}
              icon={secret ? <Lock strokeWidth={1.75} /> : undefined}
            >
              {block.submitLabel.trim() || t('common:actions.send')}
            </Button>
          )}
        </div>
      </form>
    </BlockCard>
  );
}
