import type { WriteTx } from '../db';
import type { SkillImport } from '../skills';
import type { AgentArchiveSource, ArchiveFile } from '../storage';
import { invalid } from './package-format';
import { type CheckedFile, importTree, type PackageFile } from './package-disk';
import { historyChunks } from './package-history';
import { models, optOuts, review, type Draft } from './package-review';
import { REVIEW_TTL } from './import-routines';
import type { TransferContext } from './transfer-ports';

function resources(t: TransferContext, id: string, bytes: number) {
  let hold = t.accounting.reserveWorkspace(bytes, 'artifact');
  const plans: SkillImport[] = [];
  const copies: string[] = [];
  const texts: string[] = [];
  const copiedBlobs = new Set<string>();
  const knowledge = new Map<string, string>();
  const temporary = (ordinal: number) => ({
    kind: 'export' as const,
    id: 'agent-import:' + id + ':' + ordinal,
  });
  const readable = (ordinal: number) => ({
    kind: 'skill_file' as const,
    id: 'review:' + id + ':text:' + ordinal,
  });
  return {
    plans,
    reserveHistory(measured: number) {
      // Resize synchronously before any file or blob copy. A refusal abandons the whole stage.
      hold.release();
      hold = t.accounting.reserveWorkspace(bytes + measured, 'artifact');
    },
    knowledge,
    copiedBlobs,
    async skill(folder: string, files: readonly ArchiveFile[], redacted: boolean) {
      const plan = await t.skills.prepareImport(folder, files);
      plans.push(plan);
      if (redacted) plan.review.secretDetected = true;
      for (const file of plan.review.files) if (file.textBlobId) texts.push(file.textBlobId);
    },
    async file(file: PackageFile, check: CheckedFile) {
      if (!file.name.startsWith('knowledge/')) return;
      const name = file.name.slice('knowledge/'.length);
      const { id: blob } = await t.blobs.put(
        'bytes' in file ? file.bytes : file.open(),
        temporary(copies.length),
        { expectedId: check.blobId, maxBytes: check.size },
      );
      copies.push(blob);
      knowledge.set(name, blob);
    },
    async history(source: AgentArchiveSource, blobId: string) {
      const file = source.blob(blobId);
      const mime = source.conn.prepare('select mime from blobs where id=?').pluck().get(blobId);
      if (typeof mime !== 'string' || !/^[\w.+-]+\/[\w.+-]+$/.test(mime) || mime.length > 255)
        invalid();
      const { id: blob } = await t.blobs.put(file.open(), temporary(copies.length), {
        expectedId: blobId,
        maxBytes: file.size,
        mime,
      });
      copies.push(blob);
      copiedBlobs.add(blob);
    },
    async verify() {
      const required = new Set(copies);
      for (const plan of plans)
        for (const file of plan.review.files) required.add('blb_' + file.sha256);
      for (const blob of required) if ((await t.blobs.verify(blob)) !== 'ok') invalid();
    },
    publish(tx: WriteTx) {
      texts.forEach((blob, i) => t.blobs.addRef(tx, blob, readable(i)));
    },
    unpin(tx: WriteTx) {
      copies.forEach((blob, i) => t.blobs.removeRef(tx, blob, temporary(i)));
      texts.forEach((blob, i) => t.blobs.removeRef(tx, blob, readable(i)));
    },
    release() {
      hold.release();
      for (const plan of plans) plan.release();
    },
  };
}
export type Stage = Awaited<ReturnType<typeof stage>>;

function reserveBytes(d: Draft) {
  let bytes = 0;
  for (const file of d.all) {
    const size = 'bytes' in file ? file.bytes.length : file.size;
    bytes += size;
    if (file.name !== 'agent.json') bytes += size;
  }
  return bytes;
}

export async function stage(t: TransferContext, client: string, d: Draft) {
  const { agents: ctx } = t;
  const id = ctx.ids.next('imp');
  const refs = resources(t, id, reserveBytes(d));
  let tree: ReturnType<typeof importTree> | undefined;
  let histories: ReturnType<typeof t.history.index> | undefined;
  try {
    tree = importTree(t, id);
    const checks: CheckedFile[] = [];
    if (d.archive && d.history.entries.length) {
      histories = t.history.index();
      for (const { name, source } of d.history.entries) {
        const generated = historyChunks(
          d.archive,
          d.history,
          histories,
          source,
          refs.reserveHistory,
        );
        checks.push(await tree.write({ name, generated }, false));
      }
    }
    for (const file of d.all) {
      const check = await tree.write(file, false);
      checks.push(check);
      await refs.file(file, check);
    }
    for (const [name, files] of d.skills)
      await refs.skill(name, files, d.sanitizedSkills.has(name));
    if (d.archive) for (const digest of d.history.digests) await refs.history(d.archive, digest);
    await tree.verify(checks);
    const created = ctx.clock.now(),
      expires = created + REVIEW_TTL;
    const disabled = optOuts(t, d.agent);
    const shown = review(
      t,
      d,
      id,
      expires,
      refs.plans.map((p) => p.review),
      disabled,
    );
    return {
      id,
      client,
      tree,
      checks,
      refs,
      shown,
      histories,
      created,
      expires,
      disabled,
      agent: d.agent,
      models: models(t, d.agent),
      manifest: JSON.stringify({ files: checks }),
      review: JSON.stringify(shown),
    };
  } catch (error) {
    try {
      ctx.db.write((tx) => refs.unpin(tx));
    } finally {
      histories?.close();
      tree?.remove();
      refs.release();
    }
    throw error;
  }
}

export function release(s: Stage) {
  s.histories?.close();
  s.tree.remove();
  s.refs.release();
}
