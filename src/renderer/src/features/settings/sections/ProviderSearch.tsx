import { useId, useState } from 'react';
import { useDialogTrigger } from '../lib/use-dialog-trigger';
import { useTranslation } from 'react-i18next';
import { useModelSelectLabels } from '@/shared/models';
import { Button, Dialog, ModelSelect } from '@/design-system/primitives';
import {
  runCommand,
  errorCode,
  errorParams,
  useDataLayer,
  useQuery,
  type OutputOf,
  type DataLayer,
} from '@/services';
import { formatCost, formatTokens } from '@/shared/lib/format';
import { QueryNotice } from '../components/QueryNotice';
import { SettingRow } from '../components/SettingRow';

type Estimate = { tokens: number; costMicro: number | null };
type Choice = {
  id: string;
  providerId: OutputOf<'providers.models'>[number]['providerId'];
  provider: string;
  model: string;
  title: string;
};
type Providers = OutputOf<'providers.list'>;
type Models = OutputOf<'providers.models'>;
type Build = NonNullable<OutputOf<'memory.embeddingStatus'>['building']>;
type Review = { choice: Choice; estimate?: Estimate; resume?: Build };

function connectedChoices(connections: Providers, models: Models) {
  const providers = new Map(
    connections.filter((c) => c.enabled && c.status === 'connected').map((c) => [c.id, c.name]),
  );
  return models.flatMap((model) => {
    const provider = providers.get(model.providerId);
    if (!provider || !model.enabled || !model.available || model.kind !== 'embedding') return [];
    return [
      {
        id: model.id,
        providerId: model.providerId,
        provider,
        model: model.slug,
        title: model.name,
      },
    ];
  });
}
function estimateOf(error: unknown): Estimate | undefined {
  if (errorCode(error) !== 'embedding.confirm_required') return;
  const params = errorParams(error);
  const tokens = params?.['tokens'];
  const cost = params?.['costMicro'];
  if (typeof tokens !== 'number' || tokens < 0) return;
  return { tokens, costMicro: typeof cost === 'number' && cost >= 0 ? cost : null };
}
function EstimateNotice({ estimate }: { estimate: Estimate }) {
  const { t, i18n } = useTranslation('settings');
  const cost =
    estimate.costMicro === null
      ? t('memory.unknown')
      : formatCost(estimate.costMicro / 1_000_000, i18n.language);
  return (
    <p role="status" className="text-sm text-fg">
      {t('memory.estimate', { tokens: formatTokens(estimate.tokens, i18n.language), cost })}
    </p>
  );
}

async function resumeBuild(layer: DataLayer, build: Build) {
  const latest = (await layer.readAfterWrites(
    'memory.embeddingStatus',
    {},
    'memory.setEmbeddingModel',
  )) as OutputOf<'memory.embeddingStatus'>;
  const now = latest.building;
  if (
    !now?.paused ||
    now.id !== build.id ||
    now.model !== build.model ||
    now.providerId !== build.providerId ||
    now.paused.reason !== build.paused?.reason ||
    now.paused.tokens !== build.paused.tokens ||
    now.paused.costMicro !== build.paused.costMicro
  )
    return false;
  await runCommand('memory.resumeEmbedding', {
    confirmEstimate: true,
    expectedSpaceId: build.id,
  });
  return true;
}

async function chooseProvider(layer: DataLayer, review: Review) {
  const { choice, estimate, resume } = review;
  const [connections, models] = await Promise.all([
    layer.readAfterWrites('providers.list', {}, 'memory.setEmbeddingModel') as Promise<Providers>,
    layer.readAfterWrites(
      'providers.models',
      { kind: 'embedding', enabledOnly: true },
      'memory.setEmbeddingModel',
    ) as Promise<Models>,
  ]);
  const offered = connectedChoices(connections, models).some(
    (c) =>
      c.id === choice.id &&
      c.providerId === choice.providerId &&
      c.model === choice.model &&
      c.provider === choice.provider,
  );
  if (!offered) return false;
  if (resume) return resumeBuild(layer, resume);
  await runCommand('memory.setEmbeddingModel', {
    kind: 'provider',
    providerId: choice.providerId,
    model: choice.model,
    ...(estimate ? { confirmEstimate: true } : {}),
  });
  return true;
}

function useReview(refresh: () => Promise<void>) {
  const layer = useDataLayer();
  const [current, setCurrent] = useState<Review>();
  const [failure, setFailure] = useState<'changed' | 'rejected'>();
  const [pending, setPending] = useState(false);
  async function submit() {
    if (!current || pending) return;
    setPending(true);
    setFailure(undefined);
    try {
      if (!(await chooseProvider(layer, current))) setFailure('changed');
      setCurrent(undefined);
    } catch (error) {
      const estimate = estimateOf(error);
      if (estimate && !current.estimate) setCurrent({ ...current, estimate });
      else {
        setFailure(errorCode(error) === 'embedding.nothing_paused' ? 'changed' : 'rejected');
        setCurrent(undefined);
      }
    } finally {
      setPending(false);
      await refresh();
    }
  }
  return { current, setCurrent, pending, failure, submit };
}

function ReviewDialog({ review }: { review: ReturnType<typeof useReview> }) {
  const { t } = useTranslation('settings');
  const { current, pending, submit, setCurrent } = review;
  if (!current) return null;
  const { choice, estimate, resume } = current;
  const cancel = () => {
    if (!pending) setCurrent(undefined);
  };
  return (
    <Dialog
      open
      title={t(estimate ? 'memory.confirmTitle' : 'memory.providerTitle')}
      description={t('memory.providerConsent', { provider: choice.provider, model: choice.model })}
      onOpenChange={(next) => {
        if (!next) cancel();
      }}
      hideClose
      size="sm"
      footer={
        <>
          <Button variant="ghost" disabled={pending} onClick={cancel}>
            {t('memory.cancel')}
          </Button>
          <Button variant="primary" loading={pending} onClick={() => void submit()}>
            {t(estimate ? 'memory.confirm' : 'memory.useProvider')}
          </Button>
        </>
      }
    >
      {estimate && <EstimateNotice estimate={estimate} />}
      {resume?.paused?.reason === 'budget' && (
        <p className="text-xs text-fg-muted">{t('memory.budget')}</p>
      )}
    </Dialog>
  );
}

function ChoiceList({
  choices,
  connections,
  models,
  status,
  review,
}: {
  choices: Choice[];
  connections: Providers;
  models: Models;
  status: OutputOf<'memory.embeddingStatus'>;
  review: ReturnType<typeof useReview>;
}) {
  const { t } = useTranslation('settings');
  const labels = useModelSelectLabels();
  const pickerId = useId();
  const triggerRef = useDialogTrigger(!!review.current, pickerId);
  const build = status.building;
  const current = build ?? status.active;
  const match = (model: Models[number]) =>
    model.providerId === current?.providerId && model.slug === current.model;
  const selected = models.find(match)?.id ?? null;
  const offered = new Set(choices.map((c) => c.id));
  const grouped = connections.map((provider) => ({
    ...provider,
    models: models.filter((m) => m.providerId === provider.id && (offered.has(m.id) || match(m))),
  }));
  const paused = build?.paused && choices.find((c) => c.id === selected);
  function choose(id: string | null) {
    const choice = choices.find((c) => c.id === id);
    if (!choice) return;
    if (build?.paused && paused?.id === id)
      review.setCurrent({ choice, estimate: build.paused, resume: build });
    else review.setCurrent({ choice });
  }
  return (
    <div className="flex flex-col items-start gap-2">
      <ModelSelect
        id={pickerId}
        providers={grouped}
        value={selected}
        onValueChange={(id) => {
          triggerRef.current = null;
          choose(id);
        }}
        disabled={review.pending || !choices.length}
        labels={labels}
        aria-label={t('rows.providerSearch.label')}
      />
      {!choices.length && <p className="text-xs text-fg-muted">{t('memory.connect')}</p>}
      {paused && (
        <Button
          size="sm"
          disabled={review.pending}
          onClick={(event) => {
            triggerRef.current = event.currentTarget;
            choose(paused.id);
          }}
        >
          {t('memory.resume', { provider: paused.provider, model: paused.title })}
        </Button>
      )}
    </div>
  );
}
export function ProviderSearch({
  status,
  refresh,
}: {
  status: OutputOf<'memory.embeddingStatus'>;
  refresh: () => Promise<void>;
}) {
  const { t } = useTranslation('settings');
  const providers = useQuery('providers.list', {});
  const models = useQuery('providers.models', { kind: 'embedding' });
  const review = useReview(async () => {
    await Promise.all([refresh(), providers.refetch(), models.refetch()]);
  });
  const ready = providers.status === 'ready' && models.status === 'ready';
  const choices = ready ? connectedChoices(providers.data ?? [], models.data ?? []) : [];
  return (
    <SettingRow
      id="providerSearch"
      below={
        <>
          {ready ? (
            <ChoiceList
              choices={choices}
              status={status}
              review={review}
              connections={providers.data ?? []}
              models={models.data ?? []}
            />
          ) : (
            <QueryNotice query={providers.status === 'ready' ? models : providers} />
          )}
          {review.failure && (
            <p role="alert" className="text-xs text-danger">
              {t(`memory.${review.failure}`)}
            </p>
          )}
          <ReviewDialog review={review} />
        </>
      }
    />
  );
}
