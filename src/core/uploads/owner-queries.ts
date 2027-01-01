import { toolOwners } from './tool-images.ts';
import { imageQuery } from './image-query.ts';
import type { Principal } from '@koda/contracts/principal';
import type { BlobOwnerKind } from '../storage';
export interface BlobVisibility {
  /** Brings bytes that only the host of a mirrored message has (L24b §5.16). */
  arrive?(blobId: string): Promise<void>;
  mcpApp?(principal: Principal, toolCallId: string, blobId: string): boolean;
  conversation(principal: Principal, conversationId: string): boolean;
  agent(principal: Principal, agentId: string): boolean;
  skill(principal: Principal, skillId: string): boolean;
  template(principal: Principal, templateId: string): boolean;
}

export type Gate =
  Exclude<keyof BlobVisibility, 'mcpApp' | 'arrive'> | 'local' | 'internal' | 'receipt' | 'source';
interface Resolver {
  kind: BlobOwnerKind;
  gate: Gate;
  query: string;
}
export const readTimestamp = `coalesce(json_extract(d.meta,'$.readAt'),r.created_at,b.created_at)`;
const audioBlock = (block: 'b' | 'prev') =>
  `${block}.type='object' AND ${block}.value->>'type'='audio'`;
const recording = (a: 'a' | 'earlier') =>
  `${a}.mime GLOB 'audio/*' AND ${a}.duration_ms>0 AND json_array_length(${a}.flags,'$.waveform')=64`;
// Only uploaded recordings have an attachment owner. They precede speech blocks in attachment
// order. Two recordings may use the same bytes, so matching just the digest is insufficient.
const matchRecording = `a.message_id=m.id AND a.blob_id=b.value->>'blobId' AND ${recording('a')}
 AND (SELECT count(*) FROM message_attachments earlier WHERE earlier.message_id=m.id AND earlier.ord<a.ord AND ${recording('earlier')})
   = (SELECT count(*) FROM json_each(m.blocks) prev WHERE prev.key<b.key AND ${audioBlock('prev')})`;
export const recordingIndex = `SELECT b.key FROM messages m, json_each(m.blocks) b, message_attachments a
 WHERE m.id=? AND a.ord=? AND a.blob_id=? AND ${audioBlock('b')} AND ${matchRecording}`;
const audio = `FROM messages m, json_each(m.blocks) b WHERE ${audioBlock('b')}
 AND NOT EXISTS (SELECT 1 FROM message_attachments a WHERE ${matchRecording})`;
const files = `(f.value->>'path') AS owner_id,f.value->>'blobId' AS blob_id`;

// Each resolver identifies a particular (owner,blob) pair. A live owner id alone cannot
// authorize a different blob, even when a stale ref still points at it.
export const resolvers: Resolver[] = [
  {
    kind: 'mcp_lock',
    gate: 'internal',
    query:
      'SELECT lock_blob_id AS blob_id,id AS owner_id,id AS scope,0 AS visible FROM mcp_servers WHERE lock_blob_id IS NOT NULL',
  },
  {
    kind: 'mcp_app',
    gate: 'conversation',
    query: `SELECT b.value->>'toolCallId' AS owner_id,b.value->>'frameBlobId' AS blob_id,
      m.conversation_id AS scope,m.status!='deleted' AS visible
      FROM messages m, json_each(m.blocks) b WHERE m.author_kind='agent' AND b.type='object'
      AND b.value->>'type'='mcp-app' AND b.value->>'toolCallId' IS NOT NULL`,
  },
  { kind: 'tool_result', gate: 'local', query: toolOwners },
  {
    kind: 'upload',
    gate: 'receipt',
    query: `SELECT id AS owner_id,blob_id,principal AS scope,expires_at AS visible FROM uploads_pending`,
  },
  {
    kind: 'attachment',
    gate: 'conversation',
    query: `SELECT a.message_id||':'||a.ord AS owner_id,a.blob_id,m.conversation_id AS scope,m.status!='deleted' AS visible FROM message_attachments a JOIN messages m ON m.id=a.message_id`,
  },
  {
    kind: 'image_block',
    gate: 'conversation',
    query: imageQuery(),
  },
  {
    kind: 'audio_block',
    gate: 'conversation',
    query: `SELECT m.id||':'||b.key AS owner_id,b.value->>'blobId' AS blob_id,m.conversation_id AS scope,m.status!='deleted' AS visible ${audio}`,
  },
  {
    kind: 'artifact_version',
    gate: 'agent',
    query: `SELECT v.artifact_id||':'||v.version AS owner_id,v.blob_id,a.agent_id AS scope,a.state!='deleted' AS visible FROM artifact_versions v JOIN artifacts a ON a.id=v.artifact_id`,
  },
  {
    kind: 'knowledge_item',
    gate: 'agent',
    query: `SELECT id AS owner_id,blob_id,agent_id AS scope,status!='deleting' AS visible FROM knowledge_items`,
  },
  {
    kind: 'skill_file',
    gate: 'skill',
    query: `SELECT v.skill_id||':'||v.version||':'||${files},v.skill_id AS scope,s.state='active' AS visible FROM skill_versions v JOIN skills s ON s.id=v.skill_id, json_each(v.files) f WHERE f.type='object'`,
  },
  {
    kind: 'template_skill',
    gate: 'template',
    query: `SELECT s.template_id||':'||s.name||':'||${files},s.template_id AS scope,t.deleted_at IS NULL AS visible FROM agent_template_skills s JOIN agent_templates t ON t.id=s.template_id, json_each(s.files) f WHERE f.type='object'`,
  },
  {
    kind: 'avatar',
    gate: 'local',
    query: `SELECT id AS owner_id,avatar_blob AS blob_id,id AS scope,1 AS visible FROM profile`,
  },
  {
    kind: 'derivative',
    gate: 'source',
    query: `SELECT d.source_blob_id||':'||d.kind||':'||d.params AS owner_id,d.blob_id,d.source_blob_id AS scope,${readTimestamp} AS visible,
 CASE WHEN d.kind='page-inline' THEN d.params END AS page
 FROM blob_derivatives d JOIN blobs b ON b.id=d.blob_id
 LEFT JOIN blob_refs r ON r.owner_kind='derivative' AND r.blob_id=d.blob_id AND r.owner_id=d.source_blob_id||':'||d.kind||':'||d.params`,
  },
];
