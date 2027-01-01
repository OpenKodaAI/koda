import { idSchema } from '@koda/contracts/schemas/ids';
import * as z from 'zod';
import type { Principal } from '@koda/contracts/principal';
import type { FormSkill } from '../agents';
import type { WriteTx } from '../db';
import { KodaError } from '../kernel';
import { copy } from './changes';
import { disabledSkills, librarySkills, skillFacts, setDisabled } from './enabled';
import { claimedFile, fileSchema, type StoredFile } from './files';
import { read, snapshot, type Context, type Draft } from './records';
import { create, purge, refs } from './versions';
import type { SkillAgents } from './ports';

const provenance = snapshot.pick({
  author: true,
  tainted: true,
  trusted: true,
  extra: true,
  note: true,
  runId: true,
});
const template = z.object({
  name: z.string(),
  title: z.string(),
  description: z.string(),
  instructions: z.string(),
  tools: z.string(),
  files: z.string(),
  provenance: z.string().nullable(),
});

function originals(ctx: Context, agentId: string) {
  return ctx.db.conn
    .prepare("select id from skills where agent_id=? and state='active' order by name")
    .pluck()
    .all(agentId) as string[];
}
function templates(tx: WriteTx, templateId: string) {
  const rows = tx.conn
    .prepare(
      `select s.* from agent_template_skills s join agent_templates t on t.id=s.template_id
 where s.template_id=? and t.deleted_at is null`,
    )
    .all(templateId);
  return new Map(
    rows.map((raw) => {
      const row = template.parse(raw);
      const facts = row.provenance
        ? provenance.parse(JSON.parse(row.provenance))
        : {
            author: 'import' as const,
            tainted: true,
            trusted: false,
            extra: {},
            note: null,
            runId: null,
          };
      return [
        row.name,
        snapshot.parse({
          ...row,
          ...facts,
          tools: JSON.parse(row.tools),
          files: JSON.parse(row.files),
        }),
      ];
    }),
  );
}
function snapshotFiles(form: FormSkill, source: Draft | undefined) {
  return form.files.map((file) => {
    const prior = source?.files.find(
      (item) => item.path === file.name && item.sizeBytes === file.sizeBytes,
    );
    if (!prior) throw new KodaError('skill.file_not_found');
    return prior;
  });
}

function seed(
  ctx: Context,
  tx: WriteTx,
  id: string,
  form: FormSkill,
  principal: Principal,
  source?: Draft,
) {
  if (ctx.redact(JSON.stringify(form)) !== JSON.stringify(form))
    throw new KodaError('skill.invalid');
  const files: StoredFile[] = snapshotFiles(
    { ...form, files: form.files.filter((f) => !f.uploadId) },
    source,
  );
  for (const f of form.files) {
    if (!f.uploadId) continue;
    const owner = { kind: 'skill_file' as const, id: 'claim:' + f.uploadId };
    const upload = ctx.claims.claim(tx, principal, f.uploadId, owner);
    if (upload.name !== f.name || upload.sizeBytes !== f.sizeBytes)
      throw new KodaError('upload.expired');
    ctx.blobs.removeRef(tx, upload.blobId, owner);
    files.push(claimedFile(ctx.blobs, upload));
  }
  const facts = source
    ? provenance.parse(source)
    : {
        tainted: false,
        extra: {},
        author: 'user' as const,
        runId: null,
        note: null,
        trusted: true,
      };
  const draft: Draft = {
    ...facts,
    ...form,
    files,
    trusted: principal === 'local-desktop' && facts.trusted,
  };
  create(ctx, tx, draft, {
    principal,
    source: 'custom',
    target: { scope: 'agent', agentId: idSchema('agt').parse(id) },
  });
}

export function agentPort(ctx: Context): SkillAgents {
  return {
    createMany(tx, id, forms, options) {
      const seeds = options?.templateId ? templates(tx, options.templateId) : undefined;
      for (const form of forms)
        seed(ctx, tx, id, form, options?.principal ?? 'system', seeds?.get(form.name));
    },
    copy(tx, from, to, principal = 'system') {
      for (const id of originals(ctx, from)) {
        const row = read(ctx, id);
        copy(
          ctx,
          tx,
          row,
          { scope: 'agent', agentId: idSchema('agt').parse(to) },
          principal,
          row.name,
          row.title,
        );
      }
    },
    count: (id) => originals(ctx, id).length,
    factsOf: (ids) => skillFacts(ctx, ids),
    librarySkills: () => librarySkills(ctx),
    disabledSkills: (id) => disabledSkills(ctx, id),
    setDisabled: (tx, id, names) => setDisabled(ctx, tx, id, names),
    enabledLibrarySkills(id) {
      return ctx.db.conn
        .prepare(
          `select name from skills s where scope='global' and state='active'
      and not exists(select 1 from agent_disabled_skills where agent_id=? and skill_id=s.id) order by name`,
        )
        .pluck()
        .all(id) as string[];
    },
    deleteForAgent(id) {
      const rows = ctx.db.conn
        .prepare('select id from skills where agent_id=?')
        .pluck()
        .all(id) as string[];
      ctx.db.write((tx) => {
        for (const skillId of rows) purge(ctx, tx, skillId);
      });
    },
    captureTemplate(tx, templateId, agentId, principal) {
      const insert = tx.conn
        .prepare(`insert into agent_template_skills(template_id,name,title,description,instructions,
      tools,files,provenance) values (?,?,?,?,?,?,?,?)`);
      for (const id of originals(ctx, agentId)) {
        const row = read(ctx, id);
        const facts = provenance.parse({
          ...row,
          trusted: row.trusted && principal === 'local-desktop',
        });
        insert.run(
          templateId,
          row.name,
          row.title,
          row.description,
          row.instructions,
          JSON.stringify(row.tools),
          JSON.stringify(row.files),
          JSON.stringify(facts),
        );
        refs(ctx, tx, 'addRef', row.files, {
          kind: 'template_skill',
          id: templateId + ':' + row.name,
        });
      }
    },
    releaseTemplate(tx, templateId) {
      const rows = tx.conn
        .prepare('select * from agent_template_skills where template_id=?')
        .all(templateId);
      for (const raw of rows) {
        const row = template.parse(raw);
        refs(ctx, tx, 'removeRef', fileSchema.array().parse(JSON.parse(row.files)), {
          kind: 'template_skill',
          id: templateId + ':' + row.name,
        });
      }
    },
  };
}
