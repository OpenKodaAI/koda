import { useTranslation } from 'react-i18next';
import { KeyValue, Meter } from '@/design-system/primitives';
import { Mascot, mascotPalette } from '@/design-system/mascots';
import { useModelViews } from '@/services';
import { useAgentContextUsage, useLiveMood } from '@/shared/agents';
import { formatBytes, formatPercent, formatTokens } from '@/shared/lib/format';
import { countText, knownMemoryCount } from '../lib/counts';
import { useDraft } from '../store/draft-context';
import { AgentEffortPill } from '../common/AgentEffortPill';
import { AgentModelIcon } from '../common/AgentModelIcon';
import { roleLabel } from '@/shared/lib/role-label';

/** Right panel on the editor: the draft agent, live, with the few facts that matter. */
export function EditorPreviewPanel() {
  const { t, i18n } = useTranslation('agents');
  const draft = useDraft((state) => state.draft);
  const originalId = useDraft((state) => state.original.id);
  const mood = useLiveMood(originalId, draft.mood);
  // From the Core's live snapshot; `null`, and not drawn, while it has none.
  const share = useAgentContextUsage({ id: originalId, contextUsage: draft.contextUsage });
  const models = useModelViews();
  const model = models.data?.find((item) => item.id === draft.modelId);
  const palette = mascotPalette(draft.mascot.hue);
  const { storage } = draft;

  return (
    <div className="flex flex-col gap-5 p-3">
      <h2 className="px-1 text-2xs font-medium text-fg-muted">{t('editor.preview')}</h2>
      <div className="flex flex-col items-center gap-3 pt-2">
        <div
          className="flex size-48 items-center justify-center rounded-full"
          style={{
            background: `radial-gradient(circle at 50% 55%, ${palette.soft}, transparent 70%)`,
          }}
        >
          <Mascot spec={draft.mascot} mood={mood} size="2xl" label={draft.name} />
        </div>
        <div className="flex min-w-0 flex-col items-center gap-0.5 text-center">
          <span className="max-w-full truncate text-base font-medium">{draft.name}</span>
          <span className="max-w-full truncate text-sm text-fg-secondary">
            {roleLabel(draft.role)}
          </span>
        </div>
      </div>
      <KeyValue
        className="px-1"
        items={[
          {
            label: t('model.model'),
            value: (
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <AgentModelIcon modelId={draft.modelId} providerId={draft.providerId} />
                <span className="truncate">{model?.name ?? draft.modelId}</span>
              </span>
            ),
          },
          { label: t('model.effort'), value: <AgentEffortPill effort={draft.effort} /> },
          {
            label: t('sections.memory'),
            value: countText(draft.counts?.memory ?? knownMemoryCount(draft.memory), (count) =>
              t('memory.count', { count }),
            ),
          },
          // Usage is unknown until the Core measures it (L02, M4): no made-up figure.
          ...(draft.usageKnown
            ? [
                {
                  label: t('sections.storage'),
                  value:
                    storage.limitBytes === null
                      ? formatBytes(storage.usedBytes)
                      : t('storage.usedOf', {
                          used: formatBytes(storage.usedBytes),
                          limit: formatBytes(storage.limitBytes),
                        }),
                },
              ]
            : []),
        ]}
      />
      {share === null ? null : (
        <div className="flex flex-col gap-1.5 px-1">
          <div className="flex items-center justify-between text-xs text-fg-muted">
            <span>{t('model.contextUsage')}</span>
            <span className="tabular">
              {formatPercent(share)}
              {model ? ` · ${formatTokens(model.contextWindow * share, i18n.language)}` : ''}
            </span>
          </div>
          <Meter value={share} warnAt={0.8} criticalAt={0.9} aria-label={t('model.contextUsage')} />
        </div>
      )}
    </div>
  );
}
