import type { Migration } from './types';

/**
 * L06 §2.3 `steps.blocks_end`: for a model step, how many blocks its message had once the step's
 * text was closed. The assembler splits an agent message into one assistant/tool pair per model
 * step with it (L07 §5.1 section 12; adv-m3 renderer #5). Null on tool steps and older rows.
 */
export const engineStepBlocks: Migration = {
  id: '20261221000800_engine_step_blocks',
  sql: `
ALTER TABLE steps ADD COLUMN blocks_end INTEGER CHECK (blocks_end IS NULL OR blocks_end >= 0);
`,
};
