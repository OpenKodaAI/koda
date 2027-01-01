import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { useCommand, type OutputOf } from '@/services';
import { formatCost, formatNumber } from '@/shared/lib/format';
import { translateMessage } from '@/shared/i18n/translate-message';

type Item = OutputOf<'knowledge.get'>;
type Estimate = NonNullable<Item['paused']>;

function Quantity({ estimate }: { estimate: Estimate }) {
  const { t, i18n } = useTranslation('agents');
  const { pages, durationMs, tokens, purpose } = estimate;
  const number = (n: number) => formatNumber(n, i18n.language);
  if (purpose === 'ocr')
    return pages === undefined ? null : t('indexing.pages', { count: pages, value: number(pages) });
  if (purpose === 'transcription')
    return durationMs === undefined
      ? null
      : t('indexing.seconds', { value: number(durationMs / 1000) });
  return tokens || purpose === 'embedding'
    ? t('indexing.tokens', { count: tokens, value: number(tokens) })
    : null;
}

function Price({ costMicro }: Pick<Estimate, 'costMicro'>) {
  const { t, i18n } = useTranslation('agents');
  if (costMicro === null) return t('indexing.costUnknown');
  // A small positive quote must not look like free processing after currency rounding.
  const usd = costMicro / 1_000_000;
  return usd > 0 && usd < 0.001
    ? '< ' + formatCost(0.001, i18n.language)
    : formatCost(usd, i18n.language);
}

export function KnowledgeResume({
  item,
  estimate,
  refresh,
}: {
  item: Item;
  estimate: Estimate;
  refresh: () => Promise<void>;
}) {
  const { t } = useTranslation('agents');
  const resume = useCommand('knowledge.resume');
  const interrupted = item.warnings.some((w) => w.key === 'agents.indexing.mediaInterrupted');
  const { estimateId, purpose, modelId } = estimate;
  const description = useId();
  const label = interrupted
    ? 'indexing.retryMedia'
    : estimate.reason === 'budget'
      ? 'indexing.retryBudget'
      : 'indexing.confirmEstimate';
  async function proceed() {
    const updated = await resume.run({
      id: item.id,
      confirmEstimate: true,
      ...(estimateId ? { estimateId } : {}),
    });
    if (!updated) await refresh();
  }
  return (
    <div className="flex flex-col gap-2">
      {!interrupted && (
        <div id={description} className="flex flex-wrap gap-x-2 gap-y-1 text-fg-secondary">
          {purpose && <span>{t(`indexing.purpose.${purpose}`)}</span>}
          {modelId && <bdi className="font-mono break-all">{modelId}</bdi>}
          <span className="tabular-nums">
            <Quantity estimate={estimate} />
          </span>
          <span className="tabular-nums">
            <Price costMicro={estimate.costMicro} />
          </span>
        </div>
      )}
      {resume.error && <p role="alert">{translateMessage(resume.error.messageRef)}</p>}
      <Button
        aria-describedby={interrupted ? undefined : description}
        disabled={resume.state === 'pending' || resume.state === 'saved'}
        onClick={() => void proceed()}
      >
        {t(label)}
      </Button>
    </div>
  );
}
