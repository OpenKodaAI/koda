import { join } from 'node:path';
import { PathGrantSchema } from '@koda/contracts/schemas/path-grant';
import { ImportReviewSchema, type ImportReview } from '@koda/contracts/entities/agent-import';
import { ModelIdSchema } from '@koda/contracts/entities/model';
import { agentNameKey } from '@koda/contracts/entities/agent';
import type { ArchiveFile, AgentArchiveSource } from '../storage';
import { KodaError, toIso } from '../kernel';
import { takenNames } from './context';
import { decodePackage, encodePackage, invalid, type PortableAgent } from './package-format';
import type { TransferContext } from './transfer-ports';
import { validateFiles, type PackageFile } from './package-disk';
import { planHistory } from './package-history';
import { packageSource } from './package-source';

export async function selected(t: TransferContext, grant: string, client: string) {
  if (!PathGrantSchema.safeParse(grant).success) invalid();
  if (!t.paths) throw new KodaError('path.grant_invalid');
  const { path, kind } = t.paths.redeem(grant, client);
  t.verifySource(path);
  const { AGENT_ARCHIVE_LIMITS: limits, readValidatedFolder, readValidatedZip } = t.archives;
  const folder = kind === 'directory';
  const files = folder
    ? await readValidatedFolder(path, limits)
    : await readValidatedZip(path, limits);
  t.verifySource(path);
  if (folder) for (const file of files) t.verifySource(join(path, file.name));
  if (!folder && !files.some((f) => f.name === 'agent.json')) {
    const top = files[0]?.name.split('/')[0];
    if (!top?.endsWith('.koda-agent') || files.some((f) => !f.name.startsWith(top + '/')))
      invalid();
    return files.map((f) => ({ ...f, name: f.name.slice(top.length + 1) }));
  }
  return files;
}

function reviewedKnowledge(agent: PortableAgent, files: Map<string, PackageFile>) {
  const pending = new Map(files);
  const items: ImportReview['knowledge'] = agent.knowledge.map(({ name, location, ...fields }) => {
    const file = fields.origin === 'upload' ? pending.get(name) : undefined;
    if (file) pending.delete(name);
    return {
      ...fields,
      name,
      location: location ?? '',
      ...(file ? { sizeBytes: 'bytes' in file ? file.bytes.length : file.size } : {}),
    };
  });
  for (const [name, file] of pending) {
    items.push({
      kind: 'file',
      origin: 'upload',
      name,
      location: '',
      sizeBytes: 'bytes' in file ? file.bytes.length : file.size,
    });
  }
  return items;
}

function parts(files: PackageFile[]) {
  const skills = new Map<string, ArchiveFile[]>(),
    knowledge = new Map<string, PackageFile>();
  for (const file of files) {
    if (file.name === 'agent.json') continue;
    const [kind, name, ...tail] = file.name.split('/');
    if (!name) invalid();
    if (kind === 'knowledge' && !tail.length) {
      knowledge.set(name, file);
      continue;
    }
    if (kind !== 'skills' || !tail.length || !('bytes' in file)) invalid();
    const own = skills.get(name) ?? [];
    own.push({ ...file, name: tail.join('/') });
    skills.set(name, own);
  }
  return { skills, knowledge };
}

export type Draft = Awaited<ReturnType<typeof prepareDraft>>;

export async function prepareDraft(
  t: TransferContext,
  input: { files: ArchiveFile[] } | { archive: AgentArchiveSource; agentId: string },
) {
  const archive = 'archive' in input ? input.archive : undefined;
  const files =
    'files' in input
      ? input.files
      : await packageSource(t, input.agentId, input.archive.include, input.archive);
  const manifest = files.find((f) => f.name === 'agent.json');
  if (!manifest || !('bytes' in manifest)) invalid();
  const { envelope, redacted } = decodePackage(manifest.bytes, t.redact);
  const sanitizedSkills = new Set<string>();
  const clean = files.map((file) => {
    if (file === manifest) return { ...manifest, bytes: encodePackage(envelope) };
    if (!('bytes' in file)) return file;
    const safe = t.sanitizeImportFile(t, file);
    if (safe !== file && file.name.startsWith('skills/'))
      sanitizedSkills.add(file.name.split('/')[1] ?? invalid());
    return safe;
  });
  const history = planHistory(t, clean, 'agentId' in input ? input.agentId : '', archive);
  const limits = {
    ...t.archives.AGENT_ARCHIVE_LIMITS,
    ...(archive ? { maxTotalBytes: archive.maxBytes, maxFileBytes: archive.maxBytes } : {}),
  };
  validateFiles(t, [...clean, ...history.entries], limits);
  const { skills, knowledge } = parts(clean);
  const { agent } = envelope;
  return {
    agent,
    archive,
    all: clean,
    skills,
    sanitizedSkills,
    entries: reviewedKnowledge(agent, knowledge),
    history,
    redacted: redacted || clean.some((f, i) => f !== files[i] && f.name !== 'agent.json'),
  };
}

export function models(t: TransferContext, agent: PortableAgent) {
  const { modelId, fallbackModelId } = agent.brain;
  const resolve = (slug: string | null) => {
    const match = slug ? t.resolveModel(slug) : null;
    if (
      match &&
      (!ModelIdSchema.safeParse(match.modelId).success ||
        match.modelId !== match.providerId + ':' + slug)
    )
      invalid();
    return match;
  };
  return { primary: resolve(modelId), fallback: resolve(fallbackModelId) };
}

export function optOuts(t: TransferContext, agent: PortableAgent) {
  const requested = new Set(agent.disabledSkills);
  const library = t.agents.skills.librarySkills().filter(({ name }) => requested.has(name));
  return new Map(library.map(({ name, id }) => [name, id]));
}

function warnings(
  t: TransferContext,
  d: Draft,
  unavailable: boolean,
  matched: ReadonlyMap<string, string>,
) {
  const keys = ['restricted'];
  if (unavailable) keys.push('modelUnavailable');
  if (d.entries.length) keys.push('untrustedKnowledge');
  if (d.redacted || d.history.redacted) keys.push('redacted');
  if (
    takenNames(t.agents).some((name) => agentNameKey(name) === agentNameKey(d.agent.identity.name))
  )
    keys.push('nameTaken');
  if (d.agent.routines.length) keys.push('pausedRoutines');
  if (d.agent.memory?.length) keys.push('pendingMemory');
  const missing = [...new Set(d.agent.disabledSkills)].filter((name) => !matched.has(name));
  return [
    ...keys.map((key) => ({ key: 'agent.import.' + key })),
    ...missing.map((name) => ({ key: 'agent.import.missingDisabledSkill', params: { name } })),
  ];
}

export function review(
  t: TransferContext,
  d: Draft,
  id: string,
  expires: number,
  skills: ImportReview['skills'],
  matched: ReadonlyMap<string, string>,
) {
  const { agent, history, archive } = d;
  const { primary, fallback } = models(t, agent);
  const unavailable = !primary || Boolean(agent.brain.fallbackModelId && !fallback);
  const parsed = ImportReviewSchema.safeParse({
    ...agent.identity,
    mascot: agent.mascot,
    tools: agent.tools,
    permissions: agent.permissions,
    instructions: agent.instructions,
    fallbackAllowCrossing: agent.brain.fallbackAllowCrossing,
    importId: id,
    expiresAt: toIso(expires),
    modelId: primary?.modelId ?? agent.brain.modelId,
    modelUnavailable: unavailable,
    skills,
    routines: agent.routines,
    knowledge: d.entries,
    memory: agent.memory ?? [],
    conversationCount: history.entries.length,
    ...(archive ? { jobId: archive.jobId, conversationBytes: history.bytes } : {}),
    warnings: warnings(t, d, unavailable, matched),
  });
  if (!parsed.success) invalid();
  return parsed.data;
}
