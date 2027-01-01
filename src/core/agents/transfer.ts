import { createHash } from 'node:crypto';
import type { ContextCaller } from '@koda/contracts/rpc/context-service';
import type { ArchiveFile } from '../storage';
import { KodaError, isKodaError } from '../kernel';
import { requireAgent } from './context';
import { purgeTemplates } from './templates';
import { slugOf } from './names';
import { invalid } from './package-format';
import { exportTree, validateFiles, type StreamFile } from './package-disk';
import { packageSource } from './package-source';
import { selected, prepareDraft } from './package-review';
import type { TransferContext, AgentTransfer, AgentTransferService } from './transfer-ports';
import { createReviews } from './transfer-reviews';
import { stage, type Stage } from './transfer-stage';
import { commit } from './transfer-commit';

function local(call: ContextCaller) {
  if (call.principal !== 'local-desktop') throw new KodaError('rpc.forbidden');
  return call.clientId;
}

async function materialize(file: StreamFile): Promise<ArchiveFile> {
  let seen = 0;
  const chunks: Buffer[] = [];
  const hash = createHash('sha256');
  for await (const chunk of file.open()) {
    if (!Buffer.isBuffer(chunk) || (seen += chunk.length) > file.size) invalid();
    hash.update(chunk);
    chunks.push(chunk);
  }
  if (seen !== file.size || 'blb_' + hash.digest('hex') !== file.blobId) invalid();
  return { name: file.name, bytes: Buffer.concat(chunks), mode: 0o100600 };
}

async function exportAgent(
  t: TransferContext,
  input: Parameters<AgentTransferService['export']>[0],
) {
  const agent = requireAgent(t.agents, input.id);
  if (!t.bridge) throw new KodaError('export.cancelled');
  const result = await t.bridge.call('os.pickSave', {
    defaultName: slugOf(agent.name) + '.koda-agent',
  });
  if (!result.path) throw new KodaError('export.cancelled');
  const path = result.path.endsWith('.koda-agent') ? result.path : result.path + '.koda-agent';
  let tree: ReturnType<typeof exportTree> | undefined;
  try {
    const source = await packageSource(t, input.id, input.include);
    validateFiles(t, source, t.archives.AGENT_ARCHIVE_LIMITS);
    const files: ArchiveFile[] = [];
    for (const file of source) files.push('bytes' in file ? file : await materialize(file));
    const checked = await prepareDraft(t, { files });
    tree = exportTree(t, path);
    const entries = [];
    for (const file of checked.all) entries.push(await tree.write(file, true));
    await tree.verify(entries);
    return { value: { path }, changeSeq: t.agents.feed.head() };
  } catch {
    tree?.remove();
    throw new KodaError('export.write_failed');
  }
}

function stageFailure(error: unknown): never {
  if (isKodaError(error)) throw error;
  invalid();
}

export function createTransfer(t: TransferContext): AgentTransfer {
  const reviews = createReviews(t);
  const { agents: ctx } = t;
  const service: AgentTransferService = {
    export(input, call) {
      local(call);
      return exportAgent(t, input);
    },
    async importStage(input, call) {
      const client = local(call);
      if ('fromArchive' in input) invalid();
      if ('path' in input || !input.grant) throw new KodaError('rpc.invalid_input');
      const items: Stage[] = [];
      try {
        const files = await selected(t, input.grant, client);
        const staged = await stage(t, client, await prepareDraft(t, { files }));
        items.push(staged);
        reviews.publish(items);
        return { value: structuredClone(staged.shown), changeSeq: ctx.feed.head() };
      } catch (error) {
        reviews.abandon(items);
        stageFailure(error);
      }
    },
    importReviews(input, call) {
      return reviews.page(input, local(call));
    },
    importCommit(input, call) {
      return commit(t, reviews, input, local(call));
    },
    importDiscard({ importId }, call) {
      reviews.discard(reviews.get(importId, local(call)));
      return { value: { ok: true }, changeSeq: ctx.feed.head() };
    },
  };
  return {
    service,
    close: reviews.close,
    async stageArchive(archive) {
      const items: Stage[] = [];
      try {
        for (const agentId of archive.agentIds) {
          const draft = await prepareDraft(t, { archive, agentId });
          items.push(await stage(t, archive.clientId, draft));
          archive.progress(items.length);
        }
        reviews.publish(items);
      } catch (error) {
        reviews.abandon(items);
        stageFailure(error);
      }
    },
    maintain() {
      reviews.expire();
      purgeTemplates(ctx);
    },
  };
}
