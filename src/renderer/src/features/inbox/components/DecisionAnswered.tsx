import { Check, Undo2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { AnsweredBy } from '@/features/phone';

export interface DecisionAnsweredProps {
  approvalId: string;
  /** What the person chose, in their words. */
  label: string;
  /** Present while the answer is held: once it went to the Core it is final (L06 §5.11.1). */
  onUndo?: (() => void) | undefined;
}

/** One line after answering: "✓ You chose Allow once", with Undo while the answer is held. */
export function DecisionAnswered({ approvalId, label, onUndo }: DecisionAnsweredProps) {
  const { t } = useTranslation('inbox');
  return (
    <div className="flex h-11 animate-fade-in items-center gap-2 rounded-lg border border-line bg-surface px-4 text-sm">
      <Check strokeWidth={1.75} className="size-4 text-success" />
      <span role="status" className="text-fg-secondary">
        {t('decision.youChose')} <strong className="font-medium text-fg">{label}</strong>
      </span>
      {onUndo ? null : <AnsweredBy approvalId={approvalId} />}
      {onUndo ? (
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto"
          icon={<Undo2 strokeWidth={1.75} />}
          onClick={onUndo}
        >
          {t('common:actions.undo')}
        </Button>
      ) : null}
    </div>
  );
}
