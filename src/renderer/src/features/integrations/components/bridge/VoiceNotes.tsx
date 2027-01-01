import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog, Switch } from '@/design-system/primitives';
import { useCommand, useQuery } from '@/services/data/hooks';
import { coreEntityId, legacyEntityId } from '@/services/legacy/fixture-ids';
import { ON_THIS_COMPUTER } from '@/services/principal';
import type { InputOf, OutputOf } from '@/services/procedures';
import { useProviderViews } from '@/services/providers';

interface Props {
  settings: OutputOf<'bridge.pairings'>['settings'];
  agentId: string | undefined;
}

type AgentRef = InputOf<'voice.capabilities'>['agentId'];

/**
 * "Transcribe voice notes": the audio leaves this computer, so each yes is for one model of one
 * connection. After either changes the Core reads the switch as off, and turning it on asks again.
 */
export function VoiceNotes({ settings, agentId }: Props) {
  const { t } = useTranslation('integrations');
  const [asking, setAsking] = useState(false);
  const { run, state } = useCommand('bridge.setSettings');
  const voice = useQuery(
    'voice.capabilities',
    { agentId: coreEntityId('agt', agentId ?? '') as AgentRef },
    { enabled: agentId !== undefined },
  );
  const providers = useProviderViews();
  const via = voice.data?.via;
  const provider = via
    ? providers.data?.find(({ id }) => id === legacyEntityId(via.providerId))?.name
    : undefined;
  const { accountId, transcribeVoice: on } = settings;
  const missing = voice.status === 'ready' && !via;
  return (
    <div className="flex flex-col gap-1.5">
      <label className="flex items-center justify-between gap-3">
        <span className="font-medium">{t('bridge.voice')}</span>
        <Switch
          size="sm"
          checked={on}
          disabled={!ON_THIS_COMPUTER || state === 'pending' || (!on && !via)}
          onCheckedChange={(next) =>
            next ? setAsking(true) : void run({ accountId, transcribeVoice: false })
          }
        />
      </label>
      <p className="text-xs text-fg-muted">
        {missing
          ? t('bridge.voiceMissing')
          : provider
            ? t('bridge.voiceSentTo', { provider })
            : t('bridge.voiceSent')}
        {ON_THIS_COMPUTER ? null : ` ${t('bridge.pairAtComputer')}`}
      </p>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t('bridge.voiceTitle')}
        description={t('bridge.voiceConfirm', { provider, model: via?.model })}
        confirmLabel={t('bridge.voiceAccept')}
        cancelLabel={t('common:actions.cancel')}
        onConfirm={async () => {
          await run({ accountId, transcribeVoice: true, acknowledge: true });
        }}
      />
    </div>
  );
}
