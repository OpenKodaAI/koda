import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge, Button, ConfirmDialog } from '@/design-system/primitives';
import { LocalModelProgress, useLocalModel } from '@/features/voice';
import { formatBytes } from '@/shared/lib/format';
import { SettingRow } from '../components/SettingRow';

/** The speech model of this computer: its download, how far it is, and its end. */
export function SpeechModel() {
  const { t } = useTranslation('settings');
  const local = useLocalModel();
  const [asking, setAsking] = useState(false);
  const { model, atComputer } = local;
  if (!model) return null;
  const size = formatBytes(model.bytes);
  const may = atComputer && model.supported;

  return (
    <SettingRow
      id="speechModel"
      description={
        <p className="text-sm text-fg-muted">
          {t(model.supported ? 'voice.model' : 'voice.modelUnsupported', {
            name: model.name,
            size,
            host: model.host,
          })}
        </p>
      }
      below={<LocalModelProgress local={local} />}
    >
      {model.state === 'ready' ? (
        <Badge size="sm" dot tone="success" role="status">
          {t('voice.modelReady')}
        </Badge>
      ) : null}
      {may && (model.state === 'absent' || model.state === 'failed') ? (
        <Button size="sm" disabled={local.pending} onClick={local.download}>
          {model.state === 'failed'
            ? t('common:actions.retry')
            : t('voice.modelDownload', { size })}
        </Button>
      ) : null}
      {may && model.state === 'downloading' ? (
        <Button
          size="sm"
          variant="ghost"
          disabled={local.pending}
          onClick={() => void local.remove()}
        >
          {t('common:actions.cancel')}
        </Button>
      ) : null}
      {may && model.state === 'ready' ? (
        <>
          <Button
            size="sm"
            variant="ghost"
            disabled={local.pending}
            onClick={() => setAsking(true)}
          >
            {t('common:actions.remove')}
          </Button>
          <ConfirmDialog
            open={asking}
            onOpenChange={setAsking}
            title={t('voice.removeTitle')}
            description={t('voice.removeText', { size })}
            cancelLabel={t('common:actions.cancel')}
            confirmLabel={t('common:actions.remove')}
            onConfirm={async () => {
              await local.remove();
            }}
          />
        </>
      ) : null}
    </SettingRow>
  );
}
