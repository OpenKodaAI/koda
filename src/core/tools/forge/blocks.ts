import * as z from 'zod';
import { MessageBlockSchema } from '@koda/contracts/entities/message-blocks';
import { isId } from '@koda/contracts/ids';
import type { ForgeCard } from '../../forge';

export const pipelineIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[-a-zA-Z0-9_{}]+$/);

function referencedBy(name: string, block: ForgeCard) {
  switch (block.type) {
    case 'ci':
      return (
        (name === 'ci_list' || name === 'ci_logs') &&
        pipelineIdSchema.safeParse(block.pipelineId).success
      );
    case 'pull-request':
      return name === 'pr_create' && block.number > 0;
    case 'issue':
      return ['issue_list', 'issue_get', 'issue_create'].includes(name) && block.number > 0;
  }
}

export function forgeBlock(name: string, repoId: string, raw: unknown): ForgeCard | null {
  const result = MessageBlockSchema.safeParse(raw);
  if (!result.success || !isId('rep', repoId)) return null;
  const block = result.data;
  if (block.type !== 'ci' && block.type !== 'issue' && block.type !== 'pull-request') return null;
  return block.repoId === repoId && referencedBy(name, block) ? block : null;
}
