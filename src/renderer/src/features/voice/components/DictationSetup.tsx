import { useEffect, useEffectEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Button, Skeleton } from '@/design-system/primitives';
import { formatBytes } from '@/shared/lib/format';
import { useLocalModel } from '../lib/use-local-model';
import { LocalModelProgress } from './LocalModelProgress';

/** The place of dictation in the settings. */
const SETTINGS = '/settings/voice';

export interface DictationSetupProps {
  /** Something can transcribe now. */
  ready: boolean;
  onStart: () => void;
  onClose: () => void;
}

/** What dictation needs, at the button that wants it (L14 §5.5). */
export function DictationSetup({ ready, onStart, onClose }: DictationSetupProps) {
  const { t } = useTranslation('voice');
  const navigate = useNavigate();
  const local = useLocalModel();
  const { model, atComputer } = local;

  const arrived = useEffectEvent(() => {
    // Nobody is recorded who went on with something else.
    if (document.hasFocus()) onStart();
  });
  useEffect(() => {
    if (ready) arrived();
  }, [ready]);

  const provider = (main: boolean) => (
    <Button
      variant={main ? 'primary' : 'ghost'}
      size="sm"
      onClick={() => {
        onClose();
        void navigate(SETTINGS);
      }}
    >
      {t('setup.useProvider')}
    </Button>
  );
  const body = (text: ReactNode, actions?: ReactNode, source?: string) => (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 className="text-base text-fg">{t('setup.title')}</h2>
        <p className="text-sm text-fg-secondary">{text}</p>
        {source ? <p className="text-xs text-fg-muted">{source}</p> : null}
      </div>
      <LocalModelProgress local={local} />
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );

  if (ready)
    return body(
      t('setup.ready'),
      <Button variant="primary" size="sm" onClick={onStart}>
        {t('setup.start')}
      </Button>,
    );
  if (!model)
    return local.query.status === 'loading' ? (
      <Skeleton className="h-24 w-full" />
    ) : (
      body(t('setup.unknown'), provider(true))
    );
  // A phone hears with the model of the computer, which only the computer fetches.
  if (!atComputer)
    return body(t(model.supported ? 'setup.atComputer' : 'setup.providerAtComputer'));
  if (!model.supported) return body(t('setup.unsupported'), provider(true));
  if (model.state === 'downloading')
    return body(
      t('setup.downloading'),
      <Button
        variant="ghost"
        size="sm"
        disabled={local.pending}
        onClick={() => void local.remove()}
      >
        {t('common:actions.cancel')}
      </Button>,
    );
  return body(
    t('setup.intro'),
    <>
      <Button variant="primary" size="sm" disabled={local.pending} onClick={local.download}>
        {model.state === 'failed'
          ? t('common:actions.retry')
          : t('setup.useComputer', { size: formatBytes(model.bytes) })}
      </Button>
      {provider(false)}
    </>,
    t('setup.source', { host: model.host }),
  );
}
