import { Fingerprint, Monitor } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AnswerBar, Button } from '@/design-system/primitives';
import { phone, useAnswerAccess, useDataLayer, useQuery } from '@/services';
import { lasts } from '@/shared/lib/lasting-answer';

export interface PhoneAnswerProps {
  approvalId: string;
  label: (option: string) => string;
  /** The answers of the card. A phone sees them only when it may give them. */
  children: ReactNode;
  /** What the answers that last mean for later. */
  note?: ReactNode;
}

/**
 * The answers of an approval on a phone (L24 §5.9, §9): the ones of the card, a confirmation with
 * the face or the finger, or the sentence that the computer decides.
 */
export function PhoneAnswer({ approvalId, ...props }: PhoneAnswerProps) {
  const { target } = useDataLayer();
  return target === 'pwa' && approvalId.startsWith('apr_') ? (
    <Answer approvalId={approvalId as `apr_${string}`} {...props} />
  ) : (
    props.children
  );
}

function Answer({
  approvalId,
  label,
  children,
  note,
}: PhoneAnswerProps & { approvalId: `apr_${string}` }) {
  const { t } = useTranslation();
  const { data: approval, refetch } = useQuery('approvals.get', { approvalId });
  const access = useAnswerAccess(approval);
  const [state, setState] = useState<'idle' | 'asking' | 'failed'>('idle');
  if (!approval) return null;
  if (access === 'answer') return children;
  if (access !== 'biometric')
    return (
      <p className="flex items-center gap-2 text-sm text-fg-secondary">
        <Monitor strokeWidth={1.75} className="size-4 shrink-0" aria-hidden />
        {t(`pwa.answer.${access}`)}
      </p>
    );
  const confirm = async (option: (typeof approval.options)[number]) => {
    setState('asking');
    try {
      await phone()?.session.confirmApproval(approval, option);
      setState('idle');
    } catch {
      // The question counts once, so the next try needs another one.
      setState('failed');
      void refetch();
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <AnswerBar
        note={note}
        answers={approval.options.map((option, index) => ({
          id: option,
          lead: index === 0,
          lasting: lasts(option),
          button: (
            <Button
              key={option}
              variant={index === 0 ? 'primary' : 'secondary'}
              icon={index === 0 ? <Fingerprint strokeWidth={1.75} /> : undefined}
              disabled={state === 'asking'}
              onClick={() => void confirm(option)}
            >
              {label(option)}
            </Button>
          ),
        }))}
      />
      <p role="status" className="text-xs text-fg-muted">
        {t(state === 'failed' ? 'pwa.answer.failed' : 'pwa.answer.biometric')}
      </p>
    </div>
  );
}
