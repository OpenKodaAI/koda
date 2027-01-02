import {
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleX,
  GitBranch,
  GitCommitHorizontal,
  TriangleAlert,
} from 'lucide-react';
import { Timestamp } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { formatDuration } from '@/shared/lib/format';
import { useBlocksT } from '../../use-blocks-t';
import { namesOf, shortCommit, textOf } from '../item-facts';
import { Fact, Facts } from '../parts/Facts';
import { Figures } from '../parts/Figures';
import { ItemFrame } from '../parts/ItemFrame';
import { hasImage, ZoomImage } from '../parts/ItemImage';
import { ItemState } from '../parts/ItemState';
import { ItemText } from '../parts/ItemText';
import { ItemTitle } from '../parts/ItemTitle';
import type { ServiceItemProps } from '../service-card';

const glyphs = {
  neutral: [CircleDot, 'text-fg-muted'],
  success: [CircleCheck, 'text-success'],
  warning: [TriangleAlert, 'text-warning'],
  danger: [CircleX, 'text-danger'],
  info: [CircleDashed, 'text-info'],
  ai: [CircleDashed, 'text-ai'],
} as const;

/** A deployment, a build or a pipeline: how it ended, from which branch, and how long it took. */
export function DeploymentItem({ item, detail }: ServiceItemProps) {
  const { t } = useBlocksT();
  const { state, branch, commit, durationSeconds, at, place } = item;
  const [Glyph, color] = glyphs[state?.tone ?? 'neutral'];
  const [author] = namesOf(item, 'author', 'owner');
  const text = textOf(item);
  const took = durationSeconds === undefined ? undefined : formatDuration(durationSeconds);
  const sha = commit ? shortCommit(commit) : undefined;

  return (
    <ItemFrame
      item={item}
      detail={detail}
      cover={
        detail && hasImage(item) ? (
          <ZoomImage item={item} className="aspect-[16/9] w-full" />
        ) : undefined
      }
      lead={
        <Glyph
          strokeWidth={1.75}
          aria-hidden
          className={cn('shrink-0', detail ? 'mt-0.75 size-4.5' : 'mt-0.5 size-4', color)}
        />
      }
      aside={at ? <Timestamp date={at} className="text-xs leading-5" /> : undefined}
    >
      <ItemTitle item={item} detail={detail} />
      {detail ? (
        <>
          <Facts>
            {state ? <ItemState state={state} /> : null}
            {place ? <Fact>{place}</Fact> : null}
          </Facts>
          {text ? <ItemText text={text} detail /> : null}
          <Figures
            items={[
              branch ? { label: t('service.fact.branch'), value: branch, mono: true } : undefined,
              sha ? { label: t('service.fact.commit'), value: sha, mono: true } : undefined,
              took ? { label: t('service.fact.duration'), value: took } : undefined,
              author ? { label: t('service.fact.author'), value: author } : undefined,
            ]}
          />
        </>
      ) : (
        <Facts>
          {state ? <ItemState state={state} /> : null}
          {place ? <Fact>{place}</Fact> : null}
          {branch ? (
            <Fact icon={<GitBranch strokeWidth={1.75} aria-hidden />}>
              <span className="font-mono">{branch}</span>
            </Fact>
          ) : null}
          {sha ? (
            <Fact icon={<GitCommitHorizontal strokeWidth={1.75} aria-hidden />}>
              <span className="font-mono">{sha}</span>
            </Fact>
          ) : null}
          {took ? <span>{took}</span> : null}
        </Facts>
      )}
    </ItemFrame>
  );
}
