import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import { Link } from 'react-router';
import type { HomePipeline as Pipeline } from '../lib/summary';
import { pipelineHref } from '@/services/code';
import { StatusGlyph, type AgentStatus } from '@/design-system/primitives';
import { rowLink } from '../lib/styles';

export interface PipelineRowProps {
  pipeline: Pipeline;
  now: Date;
}

const glyph: Record<Pipeline['status'], AgentStatus> = {
  success: 'done',
  failure: 'failed',
  running: 'working',
  queued: 'queued',
  skipped: 'idle',
  cancelled: 'idle',
};

/** `✕ Hoist loadPlans out of render   feature/checkout-flow-v2  48m`. The mark is the result. */
export function PipelineRow({ pipeline, now }: PipelineRowProps) {
  const { t } = useTranslation('home');
  const dates = useDates();
  return (
    <Link
      to={pipelineHref(pipeline.repoId, pipeline.id)}
      title={`${pipeline.name} · ${pipeline.branch}`}
      className={rowLink}
    >
      <StatusGlyph
        status={glyph[pipeline.status]}
        size={16}
        label={t(`git.ci.${pipeline.status}`)}
      />
      <span className="min-w-0 flex-1 truncate text-fg">{pipeline.commitMessage}</span>
      <span className="hidden max-w-44 shrink truncate font-mono text-[11px] text-fg-muted @lg/work:inline">
        {pipeline.branch}
      </span>
      <span className="shrink-0 text-xs text-fg-muted tabular">
        {dates.relative(pipeline.startedAt, now)}
      </span>
    </Link>
  );
}
