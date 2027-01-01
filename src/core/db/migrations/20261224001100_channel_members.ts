import type { Migration } from './types';

export const channelMembers: Migration = {
  id: '20261224001100_channel_members',
  sql: `
CREATE TABLE conversation_members (
 conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
 agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
 role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('lead','member')),
 joined_at INTEGER NOT NULL,
 joined_via TEXT NOT NULL CHECK(joined_via IN ('created','added','mention','destination')),
 joined_by TEXT NOT NULL,
 position INTEGER NOT NULL CHECK(position >= 0),
 PRIMARY KEY(conversation_id,agent_id)
) STRICT;
CREATE UNIQUE INDEX conversation_members_lead ON conversation_members(conversation_id) WHERE role='lead';
CREATE INDEX conversation_members_agent ON conversation_members(agent_id);

INSERT INTO conversation_members(conversation_id, agent_id, role, joined_at, joined_via, joined_by, position)
 SELECT id,lead_agent_id,'lead',created_at,'created','system',0 FROM conversations
 WHERE kind='channel' AND lead_agent_id IS NOT NULL;
`,
};
