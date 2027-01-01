import { AudioBlockSchema } from '@koda/contracts/entities/message-blocks';
import type { Principal } from '@koda/contracts/principal';
import type { Db } from '../../db';
import type { EngineRuns } from '../../engine';
import { KodaError } from '../../kernel';
import type { AudioWriter, AppendTranscript, BlobVisibility } from '../../uploads';

// Remote clients have already passed L01's per-call scope guard. Internal tool
// calls carry the agent principal, never an implicit desktop capability.
function reader(principal: Principal) {
  return principal === 'local-desktop' || principal === 'system' || principal.startsWith('device:');
}

export function contentVisibility({ conn }: Db): BlobVisibility {
  const exists = conn.prepare("SELECT 1 FROM agents WHERE id=? AND state!='deleting'");
  const lead = conn
    .prepare('SELECT lead_agent_id FROM conversations WHERE id=? AND deleted_at IS NULL')
    .pluck();
  const skill = conn.prepare("SELECT agent_id FROM skills WHERE id=? AND state='active'").pluck();
  const template = conn.prepare('SELECT 1 FROM agent_templates WHERE id=? AND deleted_at IS NULL');
  function agent(principal: Principal, id: string) {
    return (reader(principal) || principal === 'agent:' + id) && !!exists.get(id);
  }
  return {
    agent,
    conversation(principal, id) {
      const owner = lead.get(id);
      return (
        owner !== undefined &&
        (reader(principal) || (typeof owner === 'string' && agent(principal, owner)))
      );
    },
    skill(principal, id) {
      const owner = skill.get(id);
      if (typeof owner === 'string') return agent(principal, owner);
      if (owner !== null) return false;
      return (
        reader(principal) ||
        (principal.startsWith('agent:') && agent(principal, principal.slice('agent:'.length)))
      );
    },
    template: (principal, id) => reader(principal) && !!template.get(id),
  };
}

type MessageWriter = Pick<EngineRuns['writer'], 'appendIn' | 'updateIn'>;
export function audioWriter(
  writer: () => MessageWriter,
): AudioWriter & { appendTranscript: AppendTranscript } {
  return {
    appendAudio(tx, id, block) {
      writer().appendIn(tx, id, block);
    },
    appendTranscript(tx, id, ordinal, blobId, text, index) {
      if (index === undefined) return;
      const raw = tx.conn
        .prepare(
          `SELECT json_extract(m.blocks,?) FROM messages m
    JOIN message_attachments a ON m.id=a.message_id
    WHERE m.id=? AND a.ord=? AND a.blob_id=?`,
        )
        .pluck()
        .get('$[' + index + ']', id, ordinal, blobId);
      const block = AudioBlockSchema.safeParse(typeof raw === 'string' ? JSON.parse(raw) : null);
      if (!block.success || block.data.blobId !== blobId)
        throw new KodaError('message.not_found', { params: { id } });
      writer().updateIn(tx, id, index, { ...block.data, transcript: text }, 'voice.transcribe');
    },
  };
}
