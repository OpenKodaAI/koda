import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { everyWhileVisible } from '@/shared/live';
import { Button } from '@/design-system/primitives';
import { QrCode } from './QrCode';

function useSecondsLeft(until: string): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => everyWhileVisible(1_000, () => setNow(Date.now())), []);
  return Math.max(0, Math.ceil((Date.parse(until) - now) / 1_000));
}

/** The code for the camera, and the same address for a phone that cannot read it. */
export function CodeStep({ qr, url, expiresAt }: { qr: string; url: string; expiresAt: string }) {
  const { t } = useTranslation('remote');
  const left = useSecondsLeft(expiresAt);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  const time = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  return (
    <div className="flex flex-col items-center gap-3 text-center">
      <QrCode text={qr} label={t('pair.qr')} />
      <p className="text-sm text-fg-secondary">{t('pair.scan')}</p>
      <p className="text-xs text-fg-muted tabular-nums">
        {left > 0 ? t('pair.expires', { time }) : t('pair.over.expired')}
      </p>
      <Button size="sm" variant="ghost" onClick={() => void copy()}>
        {t(copied ? 'pair.copied' : 'pair.copy')}
      </Button>
      <p className="text-xs text-fg-muted">{t('pair.private')}</p>
    </div>
  );
}
