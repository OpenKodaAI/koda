import { useTranslation } from 'react-i18next';
import { Button, toast } from '@/design-system/primitives';

/** What the person who runs the relay has to do: it serves only the rooms it was given. */
export function RelaySetup({ roomId }: { roomId: string | undefined }) {
  const { t } = useTranslation('remote');
  if (!roomId) return <p className="text-xs text-fg-muted">{t('relay.noRoom')}</p>;
  const command = `koda-relay --room ${roomId} --tls-cert fullchain.pem --tls-key privkey.pem`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      toast({ tone: 'success', title: t('relay.copied') });
    } catch {
      toast({ tone: 'danger', title: t('relay.notCopied') });
    }
  };
  return (
    <div className="flex flex-col items-start gap-1.5">
      <p className="text-xs text-fg-muted">{t('relay.command')}</p>
      <p className="w-full rounded-md bg-inset px-2 py-1.5 font-mono text-xs break-all text-fg-secondary">
        {command}
      </p>
      <Button size="sm" variant="ghost" onClick={() => void copy()}>
        {t('relay.copy')}
      </Button>
    </div>
  );
}
