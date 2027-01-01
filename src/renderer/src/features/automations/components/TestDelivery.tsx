import { Send } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { runCommand, type CoreAutomation } from '@/services';

interface Answer {
  status: number;
  step?: number | undefined;
  matched: boolean;
}

/** "Send test": the address answers a signed sample. No run starts (R4112). */
export function TestDelivery({ id }: { id: CoreAutomation['id'] }) {
  const { t } = useTranslation('automations');
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [pending, setPending] = useState(false);

  const send = async () => {
    setPending(true);
    setAnswer(null);
    try {
      setAnswer(await runCommand('automations.sendTestDelivery', { id }));
    } catch {
      // The data layer said why.
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="flex items-center gap-3">
      <Button
        size="sm"
        icon={<Send strokeWidth={1.75} />}
        loading={pending}
        onClick={() => void send()}
      >
        {t('form.sendTest')}
      </Button>
      <span role="status" className="text-xs text-fg-secondary">
        {answer
          ? answer.matched
            ? t('testDelivery.matched', { status: answer.status })
            : t('testDelivery.refused', {
                status: answer.status,
                reason: t(`testDelivery.step.${answer.step ?? 0}`, {
                  defaultValue: t('testDelivery.step.0'),
                }),
              })
          : null}
      </span>
    </div>
  );
}
