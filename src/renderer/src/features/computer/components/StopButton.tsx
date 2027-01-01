import { Square } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button, toast, type ButtonProps } from '@/design-system/primitives';
import { useCommand } from '@/services';

export interface StopButtonProps extends Pick<ButtonProps, 'size' | 'variant'> {
  sessionId: string;
  label?: string;
}

/** Ends a session at once. It never asks, and it says what happened when the Core answered. */
export function StopButton({ sessionId, label, size = 'sm', variant = 'danger' }: StopButtonProps) {
  const { t } = useTranslation('computer');
  const stop = useCommand('computer.stop');
  const run = async () => {
    const result = await stop.run({ computerSessionId: sessionId as `cus_${string}` });
    if (result) toast({ title: t(result.stopped > 0 ? 'stop.done' : 'stop.already') });
  };
  return (
    <Button
      size={size}
      variant={variant}
      loading={stop.state === 'pending'}
      icon={<Square strokeWidth={2} className="size-2.5 fill-current" />}
      onClick={() => void run()}
    >
      {label ?? t('stop.label')}
    </Button>
  );
}
