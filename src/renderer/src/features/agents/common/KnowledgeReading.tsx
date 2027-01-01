import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Checkbox, Field, ModelSelect, Select, Skeleton } from '@/design-system/primitives';
import { DownloadControl } from '@/features/settings';
import {
  mediaReadingPatch,
  coreModelId,
  useDataLayer,
  useQuery,
  type OutputOf,
  type QueryResult,
} from '@/services';
import { useModelSelectLabels } from '@/shared/models';
import { missingReading } from '../lib/knowledge';
import { Retry } from './Retry';

type Item = OutputOf<'knowledge.get'>;
type Providers = OutputOf<'providers.list'>;
type VoiceRoute = { modelId: string } | Pick<QueryResult<unknown>, 'status' | 'refetch'>;
export type Reading = Pick<Item, 'readImages' | 'ocrModelId' | 'transcribeMedia'>;
type Agent = { agentId?: string; wizardModelId?: string };
type Props = Agent & { busy: boolean } & (
    | { item: Item; files?: never; submit: (change: Partial<Reading> & { reread?: true }) => void }
    | { item?: never; files: File[]; submit: (options: Reading) => void }
  );

function available(providers: Providers | undefined) {
  return (
    providers
      ?.filter((p) => p.enabled && p.status === 'connected')
      .map((p) => ({
        ...p,
        models: p.models.filter((m) => m.enabled && m.available && m.kind === 'chat'),
      })) ?? []
  );
}

function useVoiceRoute(
  enabled: boolean,
  { agentId, wizardModelId }: Agent,
  providers: Providers,
  directory: QueryResult<Providers>,
): VoiceRoute {
  const voice = useQuery('voice.capabilities', agentId ? { agentId } : {}, { enabled });
  const active = useWizardVoice(enabled, wizardModelId, providers);
  if (wizardModelId && directory.status !== 'ready')
    return { status: directory.status, refetch: directory.refetch };
  if (active) return active;
  const route = voice.data?.via;
  if (voice.status === 'ready' && voice.data?.dictation && route) {
    return { modelId: route.providerId + ':' + route.model };
  }
  return { status: voice.status, refetch: voice.refetch };
}

function useWizardVoice(enabled: boolean, wizardModelId: string | undefined, providers: Providers) {
  const modelId = coreModelId(wizardModelId ?? '');
  const candidate = providers.some((p) =>
    p.models.some((m) => m.id === modelId && m.capabilities.includes('audio')),
  );
  const profile = useQuery('providers.profile', { modelId }, { enabled: enabled && candidate });
  if (candidate) {
    if (profile.status !== 'ready') return { status: profile.status, refetch: profile.refetch };
    if (profile.data?.runtime === 'native' && profile.data.input.includes('audio'))
      return { modelId };
  }
  return undefined;
}

function useImageModel(remote: boolean, providers: Providers, model: string) {
  const vision = providers
    .map((p) => ({ ...p, models: p.models.filter((m) => m.capabilities.includes('vision')) }))
    .filter((p) => p.models.length);
  const connected = remote && vision.some((p) => p.models.some((m) => m.id === model));
  const profile = useQuery('providers.profile', { modelId: model }, { enabled: connected });
  const validModel =
    connected &&
    profile.status === 'ready' &&
    profile.data?.runtime === 'native' &&
    profile.data.input.includes('image');
  const noVision =
    !vision.length || (!!model && !validModel && (!connected || profile.status !== 'loading'));
  return { vision, validModel, noVision, remote };
}

function useImageAvailability(mode: Reading['readImages'], modelReady: boolean) {
  const files = useQuery('memory.embeddingStatus', {}, { enabled: mode === 'local' });
  if (mode === 'off') return true;
  if (mode === 'model') return modelReady;
  return files.status === 'ready' && !!files.data?.assets?.ocr.ready;
}

function useReading(
  initial: Reading = { readImages: 'off', transcribeMedia: false },
  agent: Agent,
) {
  const local = useDataLayer().target !== 'pwa';
  const [readImages, setImages] = useState<Reading['readImages']>(initial.readImages);
  const [model, setModel] = useState(initial.ocrModelId ?? '');
  const [transcribeMedia, transcribe] = useState(initial.transcribeMedia);
  const remote = readImages === 'model';
  const needVoice = local && transcribeMedia;
  const all = useQuery(
    'providers.list',
    {},
    { enabled: local && (remote || !!agent.wizardModelId) },
  );
  const providers = available(all.status === 'ready' ? all.data : undefined);
  const images = useImageModel(local && remote, providers, model);
  const voice = useVoiceRoute(needVoice, agent, providers, all);
  const imagesReady = useImageAvailability(readImages, images.validModel);
  const options: Reading = {
    readImages,
    transcribeMedia,
    ...(remote ? { ocrModelId: model } : {}),
  };
  return { local, options, voice, setImages, setModel, transcribe, ...images, all, imagesReady };
}

function canSubmit(
  { options, local, imagesReady, voice }: ReturnType<typeof useReading>,
  patch: Partial<Reading> | undefined,
) {
  if (!local && !patch) return false;
  const requested = patch ?? options;
  if (requested.readImages && !imagesReady) return false;
  return !requested.transcribeMedia || (local && 'modelId' in voice);
}

function ImageModel({ reading }: { reading: ReturnType<typeof useReading> }) {
  const { t } = useTranslation('agents');
  const labels = useModelSelectLabels();
  const { all, vision, options, noVision } = reading;
  if (all.status === 'loading') return <Skeleton lines={1} />;
  if (all.status !== 'ready') return <Retry retry={all.refetch} />;
  return (
    <>
      <Field label={t('indexing.model')}>
        <ModelSelect
          variant="field"
          className="w-full"
          providers={vision}
          value={options.ocrModelId || null}
          labels={labels}
          disabled={!vision.length}
          onValueChange={(id) => reading.setModel(id ?? '')}
        />
      </Field>
      {noVision && <p role="alert">{t('indexing.visionSetup')}</p>}
    </>
  );
}

function TranscriptionRoute({ voice }: { voice: VoiceRoute }) {
  const { t } = useTranslation('agents');
  if ('modelId' in voice)
    return (
      <p className="text-xs break-all text-fg-secondary">
        {t('indexing.voiceRoute', { model: voice.modelId })}
      </p>
    );
  if (voice.status === 'loading') return <Skeleton lines={1} />;
  if (voice.status !== 'ready') return <Retry retry={voice.refetch} />;
  return <p role="alert">{t('indexing.voiceSetup')}</p>;
}

function readingAction(item: Item | undefined, { options, local }: ReturnType<typeof useReading>) {
  const patch = item ? mediaReadingPatch(item, options) : options;
  const label = !item
    ? 'indexing.addFiles'
    : local && !patch
      ? 'indexing.reread'
      : 'common:actions.save';
  return { patch, label } as const;
}
export function KnowledgeReading({ item, files, busy, submit, ...agent }: Props) {
  const { t } = useTranslation('agents');
  const reading = useReading(item, agent);
  const { options, local, voice } = reading;
  const { readImages, transcribeMedia } = options;
  const { patch, label } = readingAction(item, reading);
  function send() {
    if (item) submit(patch ?? { reread: true });
    else submit(options);
  }
  const missing = missingReading(
    (files ?? []).map((f) => f.type),
    options,
  );
  return (
    <>
      <Field label={t('indexing.images')}>
        <Select
          value={readImages}
          onValueChange={reading.setImages}
          options={[
            { value: 'off', label: t('indexing.off') },
            { value: 'local', label: t('indexing.device') },
            { value: 'model', label: t('indexing.remote'), disabled: !local },
          ]}
        />
      </Field>
      {readImages === 'local' && <DownloadControl kind="ocr" />}
      {reading.remote && <ImageModel reading={reading} />}
      <Checkbox
        label={t('indexing.transcribe')}
        checked={transcribeMedia}
        disabled={!local && !transcribeMedia}
        onCheckedChange={(v) => reading.transcribe(v === true)}
      />
      {transcribeMedia && local && <TranscriptionRoute voice={voice} />}
      {(transcribeMedia || readImages === 'model') && (
        <p className="text-xs text-fg-secondary">{t('indexing.charge')}</p>
      )}
      {missing && <p className="text-xs text-fg-secondary">{t(missing)}</p>}
      <Button loading={busy} disabled={!canSubmit(reading, patch) || !!missing} onClick={send}>
        {t(label)}
      </Button>
    </>
  );
}
