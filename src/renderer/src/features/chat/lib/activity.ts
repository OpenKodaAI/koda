import type { MessageBlock } from '@/domain';

/** One block of a message as it is drawn. */
export interface ShownBlock {
  /** Keeps what a person opened when the message grows. */
  key: string;
  block: MessageBlock;
  /** Its place in the message as it is stored. */
  index: number;
  /** The last of the message: where its text still arrives. */
  last: boolean;
}

type Work = Extract<MessageBlock, { type: 'work' }>;

const isWork = (block: MessageBlock): block is Work => block.type === 'work';

/**
 * The blocks of a message. With compact activity all of its work is one piece, where the agent
 * worked last: the words stand together, and one line says what was done for them.
 */
export function shownBlocks(blocks: readonly MessageBlock[], compact: boolean): ShownBlock[] {
  const works = compact ? blocks.filter(isWork) : [];
  const place = works.length > 1 ? blocks.findLastIndex(isWork) : -1;
  const last = blocks.length - 1;
  return blocks.flatMap((block, index): ShownBlock[] => {
    if (place < 0 || !isWork(block))
      return [{ key: String(index), block, index, last: index === last }];
    if (index !== place) return [];
    const whole: Work = {
      ...block,
      status: works.some((work) => work.status === 'running') ? 'running' : block.status,
      durationSeconds: works.reduce((sum, work) => sum + work.durationSeconds, 0),
      calls: works.flatMap((work) => work.calls),
    };
    return [{ key: 'work', block: whole, index, last: index === last }];
  });
}
