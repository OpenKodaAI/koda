import { createHash } from 'node:crypto';
import { nativeFileLimit, type NativeContext } from '../../integrations';
import { KodaError } from '../../kernel';
import type { AccessDeps, Authority, Invocation } from './m6-native-access-authority';
import { denied } from './m6-native-access-authority';

const unsafeName = /[\\/:\p{Cc}\p{Cf}]/u;
const inert = 'application/octet-stream';

function validateMetadata(name: string, mime: string) {
  if (
    !name.trim() ||
    ['.', '..'].includes(name.trim()) ||
    name.length > 255 ||
    unsafeName.test(name) ||
    !mime ||
    mime.length > 255 ||
    /\p{Cc}/u.test(mime)
  )
    throw new KodaError('tool.invalid_input');
}

export function fileWriter(
  d: AccessDeps,
  i: Invocation,
  access: Authority,
): NonNullable<NativeContext['storeBlob']> {
  const { accounting, blobs } = d.storage;
  const { redactor } = d.secrets;
  const { stepId, agentId } = i.call;
  const seen = new Set<string>();
  let size = 0;
  return async ({ bytes, name, mime, signal }) => {
    const check = () => {
      signal.throwIfAborted();
      access.check();
    };
    check();
    size += bytes.byteLength;
    if (size > nativeFileLimit) throw new KodaError('net.too_large');
    validateMetadata(name, mime);
    const content = Buffer.from(bytes);
    const sensitive = (value: string) =>
      value.includes('secret://') || redactor.containsSecret(value);
    if (sensitive(name) || sensitive(mime) || sensitive(content.toString('utf8'))) return denied();
    const expectedId = 'blb_' + createHash('sha256').update(content).digest('hex');
    if (seen.has(expectedId)) return expectedId;
    await accounting.ensureMeasured(agentId);
    check();
    const reservation = accounting.reserve(agentId, content.byteLength);
    try {
      const workspace = accounting.reserveWorkspace(content.byteLength, 'upload');
      try {
        const file = await blobs.put(
          content,
          { kind: 'tool_result', id: stepId },
          {
            expectedId,
            maxBytes: nativeFileLimit,
            mime: inert,
            bind(tx, blobId, sizeBytes) {
              check();
              if (sizeBytes !== content.byteLength || blobId !== expectedId) return denied();
              const inserted = tx.conn
                .prepare(
                  `insert into native_tool_files(step_id,blob_id)
              values(?,?) on conflict(step_id,blob_id) do nothing`,
                )
                .run(stepId, blobId);
              if (inserted.changes) accounting.applyDelta(tx, agentId, { artifacts: sizeBytes });
            },
          },
        );
        check();
        seen.add(file.id);
        return file.id;
      } finally {
        workspace.release();
      }
    } finally {
      reservation.release();
    }
  };
}
