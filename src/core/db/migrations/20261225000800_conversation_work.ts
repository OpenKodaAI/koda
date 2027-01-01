import type { Migration } from './types';

/**
 * The task or automation a conversation belongs to (L06 §2.1), left out of M1 until their tables
 * existed (L02 §5.4, R98).
 */
export const conversationWork: Migration = {
  id: '20261225000800_conversation_work',
  sql: `
ALTER TABLE conversations ADD COLUMN task_id TEXT REFERENCES tasks (id) ON DELETE SET NULL;
ALTER TABLE conversations ADD COLUMN automation_id TEXT REFERENCES automations (id) ON DELETE SET NULL;
CREATE INDEX conversations_task ON conversations (task_id) WHERE task_id IS NOT NULL;
CREATE INDEX conversations_automation ON conversations (automation_id) WHERE automation_id IS NOT NULL;
`,
};
