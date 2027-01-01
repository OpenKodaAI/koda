import { join } from 'node:path';
import { upload } from './m4-fixture';
import { fileDesktop } from './m6-runtime-files-fixture';

export function attachmentCases(start: Parameters<typeof fileDesktop>[0]) {
  return async function setup(external = false) {
    const f = await fileDesktop(start);
    const a = await f.turn(f.conversationId, 'codex', external);
    const source = f.d.content.uploads.attachments;
    const add = async (...files: [string, Buffer][]) => {
      const items: Awaited<ReturnType<typeof upload>>[] = [];
      for (const [name, bytes] of files) items.push(await upload(f.t.client, name, bytes));
      f.k.db.write((tx) =>
        source.attach(tx, 'local-desktop', a.messageId, items, undefined, a.runId),
      );
      return items;
    };
    const begin = async () => {
      const lease = a.start();
      await lease.beforeTurn(a.runId, new AbortController().signal);
      const relative = lease.attachments(a.runId);
      const paths = relative.map((path) => join(a.cwd, path));
      return { lease, relative, paths };
    };
    return { ...f, ...a, source, add, begin };
  };
}
