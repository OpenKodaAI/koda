import { buffer } from 'node:stream/consumers';
import * as z from 'zod';
import { SkillIdSchema, SkillSlugSchema, SkillFormSchema } from '@koda/contracts/entities/skills';
import { BlobIdSchema } from '@koda/contracts/entities/storage';
import type { AgentArchiveSource, ArchiveFile } from '../storage';
import { KodaError } from '../kernel';
import type { TransferContext } from './transfer-ports';
import { invalid } from './package-format';

const file = z.object({
  path: z.string().max(512),
  sizeBytes: z.int().nonnegative(),
  executable: z.boolean(),
  blobId: BlobIdSchema,
});
const content = SkillFormSchema.pick({
  name: true,
  description: true,
  title: true,
  tools: true,
  instructions: true,
}).extend({
  extra: z.object({
    header: z
      .string()
      .max(256 * 1024)
      .optional(),
    eol: z.enum(['\r\n', '\n']).optional(),
    trailing: z.boolean().optional(),
  }),
  files: z.array(file).max(50),
});

function readArchived(source: AgentArchiveSource, id: string, name: string) {
  const raw = source.conn
    .prepare(
      `select v.title,v.description,v.instructions,v.tools,v.files,v.frontmatter_extra as extra from skill_versions v
   join skills s on s.id=v.skill_id and s.current_version=v.version where s.id=?`,
    )
    .get(id) as Record<string, string> | undefined;
  if (!raw) invalid();
  try {
    return content.parse({
      ...raw,
      name,
      tools: JSON.parse(raw['tools'] ?? ''),
      files: JSON.parse(raw['files'] ?? ''),
      extra: JSON.parse(raw['extra'] ?? ''),
    });
  } catch {
    invalid();
  }
}

async function archivedFiles(
  t: TransferContext,
  source: AgentArchiveSource,
  id: string,
  name: string,
) {
  const skill = readArchived(source, id, name);
  t.archives.validateArchiveEntries(
    skill.files.map((f) => ({ name: f.path, size: f.sizeBytes, type: 'file' })),
    {
      ...t.archives.SKILL_ARCHIVE_LIMITS,
      maxFiles: 50,
    },
  );
  const files: ArchiveFile[] = [{ name: 'SKILL.md', bytes: t.renderSkill(skill), mode: 0o100644 }];
  const owner = source.conn.prepare(`select 1 from blob_refs r join skills s on s.id=?
   where r.owner_kind='skill_file' and r.owner_id=s.id||':'||s.current_version||':'||? and r.blob_id=?`);
  for (const file of skill.files) {
    if (!owner.get(id, file.path, file.blobId)) invalid();
    const ref = source.blob(file.blobId);
    if (ref.size !== file.sizeBytes) invalid();
    files.push({
      name: file.path,
      bytes: await buffer(ref.open()),
      mode: file.executable ? 0o100755 : 0o100644,
    });
  }
  return files;
}

export async function ownSkills(t: TransferContext, id: string, archive?: AgentArchiveSource) {
  const db = archive?.conn ?? t.agents.db.conn;
  const rows = db
    .prepare(
      `select id,name from skills where scope='agent' and agent_id=?
    and state='active' order by name,id limit 101`,
    )
    .all(id);
  const owners = z
    .array(z.object({ id: SkillIdSchema, name: SkillSlugSchema }))
    .max(100)
    .safeParse(rows);
  if (!owners.success) invalid();
  const out: ArchiveFile[] = [];
  let total = 0;
  for (const owner of owners.data) {
    const entries = archive
      ? await archivedFiles(t, archive, owner.id, owner.name)
      : await t.skills.exportFiles(owner.id);
    for (const f of entries) {
      total += f.bytes.length;
      if (
        out.length >= t.archives.AGENT_ARCHIVE_LIMITS.maxFiles ||
        total > (archive?.maxBytes ?? t.archives.AGENT_ARCHIVE_LIMITS.maxTotalBytes)
      )
        throw new KodaError('import.too_large');
      out.push({ ...f, name: 'skills/' + owner.name + '/' + f.name });
    }
  }
  return out;
}
