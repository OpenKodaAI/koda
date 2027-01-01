import * as z from 'zod';
import { ArtifactTypeSchema } from '@koda/contracts/entities/artifacts';
import { KnowledgeIdSchema } from '@koda/contracts/entities/knowledge';
import { idSchema } from '@koda/contracts/schemas/ids';
import { confined, runRoot } from '../../artifacts';
import { KodaError } from '../../kernel';
import { defineTool, type ToolCtx } from '../registry/spec';
import { memoryTools } from './memory';
import type { ContextTools } from './ports';
import { artifactRun, block, currentMessage, read, reading, runOf, searchView, write } from './run';
import { skillTools } from './skills';

const file = z
  .string()
  .min(1)
  .max(32_768)
  .refine(
    (path) =>
      !path
        .split(/[\\/]/)
        .some(
          (part) =>
            !part || part === '..' || part === '.' || part.includes(':') || part.includes('\0'),
        ),
  );
const create = z
  .strictObject({
    title: z.string().min(1).max(512),
    type: ArtifactTypeSchema,
    path: file,
    summary: z.string().max(4096),
    content: z.string().optional(),
    from_path: file.optional(),
  })
  .refine(
    (i) => (i.content === undefined) !== (i.from_path === undefined),
    'Provide content or from_path, never both.',
  );

const query = z.strictObject({
  query: z.string().min(1),
  limit: z.int().min(1).max(20).default(8),
  item_ids: z.array(KnowledgeIdSchema).min(1).optional(),
});
const attachment = z.strictObject({
  message_id: idSchema('msg'),
  ord: z.int().nonnegative(),
  pages: z.string().min(1).optional(),
});

function artifactTool(deps: ContextTools) {
  function targets(input: z.infer<typeof create>, ctx: ToolCtx) {
    const folder = deps.outputDir(ctx.agentId);
    if (!folder) return null;
    try {
      const root = runRoot(folder, artifactRun(deps.db, ctx));
      const to = { path: confined(root, input.path), access: 'write' as const };
      return input.from_path
        ? [to, { path: confined(root, input.from_path), access: 'read' as const }]
        : [to];
    } catch (err) {
      if (err instanceof KodaError && err.code === 'artifact.path_forbidden') return null;
      throw err;
    }
  }
  return defineTool({
    ...write,
    name: 'create_artifact',
    group: 'artifacts',
    input: create,
    fileTargets: targets,
    view: { ...block, target: (i) => i.path },
    description:
      'Create or version a file in the output folder. Give a relative path and either text content or a relative from_path to copy.',
    async execute(input, ctx) {
      const current = targets(input, ctx);
      if (!current || current.some(({ path }, i) => path !== ctx.approvedPaths?.[i]?.path))
        throw new KodaError('artifact.path_forbidden');
      const { title, type, path, summary, content, from_path } = input;
      const messageId = currentMessage(deps, ctx);
      const artifact = await deps.artifacts.create({
        agentId: ctx.agentId,
        ...artifactRun(deps.db, ctx),
        title,
        type,
        path,
        summary,
        ...(content !== undefined ? { content } : { fromPath: from_path! }),
      });
      deps.appendBlock(messageId, {
        type: 'artifact',
        artifactId: artifact.id,
        agentId: ctx.agentId,
      });
      return { output: { artifact_id: artifact.id, version: artifact.currentVersion } };
    },
  });
}

function attachmentTool(deps: ContextTools) {
  return defineTool({
    ...read,
    name: 'read_attachment',
    group: 'files',
    description:
      'Read an attachment of this conversation by message_id and zero-based ord. Request a page range such as 3-5 when needed.',
    input: attachment,
    view: { ...reading, target: (i) => i.message_id + ':' + String(i.ord) },
    async execute({ message_id, ord, pages }, ctx) {
      const { conversationId } = runOf(deps.db, ctx);
      const text = await deps.attachments.read({
        conversationId,
        messageId: message_id,
        ord,
        ...(pages ? { pages } : {}),
      });
      ctx.signal.throwIfAborted();
      deps.db.write((tx) => deps.taint.raise(ctx.sessionId, 'exposed', 'attachment', tx));
      return {
        output: text,
        text,
        untrusted: { source: 'read_attachment', origin: message_id, ownerRecorded: true },
      };
    },
  });
}

function knowledgeTool(deps: ContextTools) {
  return defineTool({
    ...read,
    name: 'knowledge_search',
    group: 'knowledge',
    description:
      "Retrieve passages from this agent's knowledge sources. Cite a relevant passage using its returned reference.",
    input: query,
    view: searchView,
    available: (ctx) => !!ctx.runId && deps.knowledge.available(ctx.runId),
    async execute({ query, limit, item_ids }, ctx) {
      const { external } = runOf(deps.db, ctx);
      const { tainted, ...output } = await deps.knowledge.search({
        query,
        limit,
        runId: ctx.runId,
        agentId: ctx.agentId,
        external,
        signal: ctx.signal,
        ...(item_ids ? { itemIds: item_ids } : {}),
      });
      // The reader has already applied the strongest origin. Wrap metadata and truncated excerpts too.
      const mark = {
        ...{ source: 'knowledge_search', origin: null, ownerRecorded: true },
        level: tainted ? ('tainted' as const) : ('exposed' as const),
      };
      return { output, untrusted: output.snippets.length ? mark : null };
    },
  });
}

export function contextTools(deps: ContextTools) {
  return [
    ...memoryTools(deps),
    ...skillTools(deps),
    knowledgeTool(deps),
    attachmentTool(deps),
    artifactTool(deps),
  ];
}
