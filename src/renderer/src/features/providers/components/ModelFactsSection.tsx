import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Skeleton } from '@/design-system/primitives';
import { providerCommands, useModelProfile, usePhone } from '@/services';
import { isEdited } from '../lib/model-facts';
import { useRuntimeAction } from '../runtimes/use-runtime-action';
import { ModelFactsForm } from './ModelFactsForm';

export interface ModelFactsSectionProps {
  modelId: string;
  /** A model of this computer costs nothing, so it has no price to change. */
  local: boolean;
}

/** What Koda believes about a model, and the way to correct it (L04 §9, "Edit capabilities"). */
export function ModelFactsSection({ modelId, local }: ModelFactsSectionProps) {
  const { t } = useTranslation('providers');
  const { data: facts, status, refetch } = useModelProfile(modelId);
  const { own: phone } = usePhone();
  const [editing, setEditing] = useState(false);
  const { pending, failure, run } = useRuntimeAction();
  // Only the person at this computer changes what every agent works with.
  // The rest of the drawer does without them.
  if (phone || (!facts && status === 'error')) return null;
  if (!facts) return <Skeleton className="h-16" />;
  const { catalogueKey } = facts;
  /** What the drawer shows next is what the Core has now. */
  const change = (work: () => Promise<unknown>) => () =>
    void run(async () => {
      await work();
      await refetch();
    });

  return (
    <section className="flex flex-col gap-3" aria-labelledby="model-facts-title">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h3 id="model-facts-title" className="text-sm font-medium">
            {t('drawer.facts.title')}
          </h3>
          <p className="text-xs text-fg-muted">
            {catalogueKey === null ? t('drawer.facts.unlisted') : t('drawer.facts.hint')}
          </p>
        </div>
        {catalogueKey !== null && !editing ? (
          <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>
            {t('drawer.facts.edit')}
          </Button>
        ) : null}
      </div>
      {catalogueKey !== null && editing ? (
        <ModelFactsForm
          facts={facts}
          catalogueKey={catalogueKey}
          priced={!local}
          reread={refetch}
          onClose={() => setEditing(false)}
        />
      ) : null}
      {catalogueKey !== null && !editing ? (
        <div className="flex flex-wrap gap-2 empty:hidden">
          {isEdited(facts) ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={pending}
              onClick={change(() => providerCommands.setModelFacts(catalogueKey, {}))}
            >
              {t('drawer.facts.publishedFacts')}
            </Button>
          ) : null}
          {facts.priceSource === 'user' ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={pending}
              onClick={change(() => providerCommands.setModelPrice(catalogueKey, null))}
            >
              {t('drawer.facts.publishedPrice')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {failure ? (
        <p role="alert" className="text-xs text-danger">
          {failure}
        </p>
      ) : null}
    </section>
  );
}
