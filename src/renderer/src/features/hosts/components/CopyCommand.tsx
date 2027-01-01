import { useTranslation } from 'react-i18next';
import { Button, toast } from '@/design-system/primitives';

/** A command that only the person can run, with a button that copies it. */
export function CopyCommand({ children }: { children: string }) {
  const { t } = useTranslation('hosts');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(children);
      toast({ tone: 'success', title: t('autonomy.boot.copied') });
    } catch {
      toast({ tone: 'danger', title: t('autonomy.boot.notCopied') });
    }
  };
  return (
    <>
      <pre className="w-full rounded-md bg-inset px-2 py-1.5 font-mono text-xs wrap-anywhere whitespace-pre-wrap text-fg-secondary">
        {children}
      </pre>
      <Button size="sm" variant="ghost" onClick={() => void copy()}>
        {t('autonomy.boot.copy')}
      </Button>
    </>
  );
}
