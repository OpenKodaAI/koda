import { PrincipalSchema } from '@koda/contracts/schemas/principal';
import type { AttachmentModel, AttachmentPart } from '../../uploads';
import { contentVisibility } from './content-access';
import { refused, type RuntimeFileRequest, type RuntimeFilesDeps } from './m6-runtime-files-scope';
import type { Kernel } from './types';

interface Input {
  id: string | null;
  message: string | null;
  session: string | null;
  sender: string | null;
  reader: string;
  model: string;
}
interface Reference {
  ord: number;
  live: number;
  pruned: number;
}
export interface CopyData {
  name: string;
  bytes: Uint8Array;
}

const extensions = new Map([
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['application/pdf', 'pdf'],
  ['audio/wav', 'wav'],
  ['audio/mpeg', 'mp3'],
  ['audio/ogg', 'ogg'],
  ['audio/mp4', 'm4a'],
  ['audio/webm', 'webm'],
  ['audio/flac', 'flac'],
]);

function material(d: RuntimeFilesDeps, part: AttachmentPart, ord: number): CopyData {
  if (part.type === 'text')
    return { name: ord + '.txt', bytes: Buffer.from(d.secrets.redactor.redact(part.text).text) };
  const extension =
    extensions.get(part.mediaType) ?? (part.mediaType.startsWith('audio/') ? 'audio' : refused());
  return { name: ord + '.' + extension, bytes: part.type === 'image' ? part.image : part.data };
}

export function turnInputs(k: Kernel, d: RuntimeFilesDeps) {
  const source = d.content.uploads.attachments;
  const visibility = contentVisibility(k.db);
  const turn = k.db.conn.prepare<
    [string, string, string, string],
    Input
  >(`select r.input_message_id id,m.id message,m.session_id session,e.principal sender,
    r.initiating_principal reader,r.model_id model from runs r
    left join messages m on m.id=r.input_message_id
      and m.conversation_id=r.conversation_id and m.branch='current' and m.status='complete'
    left join session_events e on e.session_id=m.session_id and e.seq=m.first_seq
      and e.type='message.created' and e.message_id=m.id
    where r.id=? and r.session_id=? and r.agent_id=? and r.conversation_id=? and r.status in ('running','waiting_input','waiting_approval')`);
  const refs = k.db.conn.prepare<[string, string, string], Reference>(`select a.ord,
    exists(select 1 from context_prunes p where p.session_id in (?,?) and p.kind='attachment'
      and p.ref_id=a.message_id||':'||a.ord) pruned,
    (b.blob_id is not null and f.status='ok' and f.size_bytes=a.size_bytes) live
    from message_attachments a
    left join blob_refs b on b.owner_kind='attachment' and b.owner_id=a.message_id||':'||a.ord and b.blob_id=a.blob_id
    left join blobs f on f.id=a.blob_id
    where a.message_id=? order by a.ord limit 11`);

  function current(input: RuntimeFileRequest, runId: string) {
    const { sessionId, agentId, conversationId } = input;
    const row = turn.get(runId, sessionId, agentId, conversationId);
    if (!row || row.id !== row.message) refused();
    if (!row.id) return;
    if (!row.session) refused();
    if (row.session !== sessionId && d.triggerSession?.(k.db, sessionId, row.id) !== row.session)
      refused();
    return { ...row, id: row.id, session: row.session };
  }
  function snapshot(input: RuntimeFileRequest, runId: string) {
    const { sessionId, conversationId } = input;
    const row = current(input, runId);
    if (!row) return;
    const owners = refs.all(sessionId, row.session, row.id);
    if (!owners.length) return;
    if (owners.length > 10 || owners.some((r, i) => r.ord !== i || (!r.live && !r.pruned)))
      refused();
    const principal = PrincipalSchema.parse(row.sender);
    const reader = PrincipalSchema.parse(row.reader);
    if (![principal, reader].every((id) => visibility.conversation(id, conversationId))) refused();
    const profile: AttachmentModel = d.profileOf?.(row.model) ?? { input: ['text'] };
    const binding = JSON.stringify([row, owners, source.list(row.id), profile]);
    return { owners, principal, reader, messageId: row.id, modelId: row.model, profile, binding };
  }

  async function prepare(
    input: RuntimeFileRequest,
    runId: string,
    signal: AbortSignal,
    check: () => void,
  ) {
    const before = snapshot(input, runId);
    const verify = () => {
      check();
      if (snapshot(input, runId)?.binding !== before?.binding) refused();
    };
    if (!before) return { items: [], verify };
    const { owners, principal, reader, messageId, modelId, profile } = before;
    const skipOrdinals = new Set(owners.filter((r) => r.pruned).map((r) => r.ord));
    if (skipOrdinals.size === owners.length) return { items: [], verify };
    const parts = await source.parts(messageId, profile, signal, {
      runId,
      principal,
      reader,
      modelId,
      skipOrdinals,
    });
    verify();
    if (parts.length !== owners.length) refused();
    const items = parts.flatMap((part, i) => (skipOrdinals.has(i) ? [] : [material(d, part, i)]));
    const taint = d.m3.guardrails.policy.taint;
    if (taint.state(input.sessionId) === 'clean')
      k.db.write((tx) => taint.raise(input.sessionId, 'exposed', 'attachment', tx));
    return { items, verify };
  }
  return { prepare, end: source.endTurn };
}
