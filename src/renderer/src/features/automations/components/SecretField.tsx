import { Copy, Eye, EyeOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, ConfirmDialog, IconButton, Input, toast } from '@/design-system/primitives';
import { REVEAL_MS } from '@/services';

export interface SecretFieldProps {
  /** Id of the field, for its label. */
  id: string;
  reveal: () => Promise<string>;
  /** Makes a new secret and returns it. */
  rotate?: () => Promise<string>;
}

/**
 * A signing secret. It is on the screen only after the person asks this computer for it, and leaves
 * again after a while (L03 §5.3); it is never part of what the page loads.
 */
export function SecretField({ id, reveal, rotate }: SecretFieldProps) {
  const { t } = useTranslation('automations');
  const [secret, setSecret] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [rotating, setRotating] = useState(false);

  useEffect(() => {
    if (secret === null) return undefined;
    const timer = window.setTimeout(() => setSecret(null), REVEAL_MS);
    return () => window.clearTimeout(timer);
  }, [secret]);

  const ask = async (get: () => Promise<string>) => {
    setPending(true);
    try {
      setSecret(await get());
    } catch {
      // Refused or declined: the data layer said why and nothing is shown.
    } finally {
      setPending(false);
    }
  };
  const copy = () => {
    if (secret === null) return;
    void navigator.clipboard?.writeText(secret);
    toast({ title: t('toast.copied'), tone: 'success', duration: 2000 });
  };

  return (
    <div className="flex items-center gap-2">
      <Input
        id={id}
        readOnly
        value={secret ?? ''}
        placeholder={t('form.secretHidden')}
        className="font-mono text-xs"
        containerClassName="flex-1"
        trailing={
          <span className="-mr-1.5 flex">
            <IconButton
              label={secret === null ? t('form.reveal') : t('form.hide')}
              size="sm"
              disabled={pending}
              onClick={() => (secret === null ? void ask(reveal) : setSecret(null))}
            >
              {secret === null ? <Eye strokeWidth={1.75} /> : <EyeOff strokeWidth={1.75} />}
            </IconButton>
            {secret === null ? null : (
              <IconButton label={t('form.copy')} size="sm" onClick={copy}>
                <Copy strokeWidth={1.75} />
              </IconButton>
            )}
          </span>
        }
      />
      {rotate ? (
        <>
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => setRotating(true)}>
            {t('form.rotate')}
          </Button>
          <ConfirmDialog
            open={rotating}
            onOpenChange={setRotating}
            title={t('rotate.title')}
            description={t('rotate.description')}
            confirmLabel={t('form.rotate')}
            cancelLabel={t('common:actions.cancel')}
            onConfirm={() => ask(rotate)}
          />
        </>
      ) : null}
    </div>
  );
}
