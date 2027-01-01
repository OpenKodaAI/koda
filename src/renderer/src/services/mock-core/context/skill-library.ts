import type { Skill, SkillDetail, ReviewSkill } from '@koda/contracts/entities/skills';
import type { UploadRef } from '@koda/contracts/entities/uploads';
import type { InputOf } from '../../procedures';
import type { MockState } from '../state';
import { fail, type MockKernel } from '../kernel';
import type { MockFile } from './files';
import { MockPackages, MockStages } from './packages';

type History = SkillDetail['versions'][number];
type Asset = MockFile & { mime: string; blobId: string; script: boolean; executable: boolean };
export type Guide = { skill: Skill; assets: Asset[]; userInvocable?: boolean };
export type Edition = Guide & { history: History };
export type SkillRecord = {
  latest: Edition;
  versions: Edition[];
  disabledBy: Set<string>;
  deleted?: number;
};
const resources = import.meta.glob<string>('../../../../../../resources/skills/*/SKILL.md', {
  query: '?raw',
  import: 'default',
  eager: true,
});
function bundled(file: string, now: string): Edition {
  const header = file.split('\n---\n')[0] ?? '';
  const invocable = /^user-invocable:[ \t]*(.*)$/m.exec(header)?.[1]?.trim();
  const name = /^name: (.+)$/m.exec(file)?.[1];
  const description = /^description: (.+)$/m.exec(file)?.[1];
  const title = /^ {2}koda-title: (.+)$/m.exec(file)?.[1];
  if (!name || !description || !title) fail('skill.invalid');
  const skill: Skill = {
    id: 'skl_builtin_' + name,
    source: 'built-in',
    name,
    title,
    description,
    instructions: file.split('\n---\n').slice(1).join('\n---\n').trim(),
    scope: 'global',
    version: 1,
    updatedAt: now,
    scriptsTrusted: true,
    files: [],
    tools: [],
    available: true,
    missingTools: [],
  };
  return {
    skill,
    assets: [],
    userInvocable: invocable === undefined || invocable === 'true',
    history: { version: 1, author: 'built-in', createdAt: now, note: null },
  };
}

export class MockSkills {
  readonly rows = new Map<string, SkillRecord>();
  readonly packages = new MockPackages<Guide[]>();
  readonly stages = new MockStages<Guide[]>();
  readonly connected = new Set<string>();
  readonly external = new Map<string, Guide>();
  constructor(kernel: MockKernel) {
    for (const file of Object.values(resources)) {
      const guide = bundled(file, kernel.iso());
      this.rows.set(guide.skill.id, { latest: guide, versions: [guide], disabledBy: new Set() });
    }
  }
  active() {
    return Array.from(this.rows.values())
      .filter((x) => x.deleted === undefined)
      .map((x) => x.latest);
  }
  library() {
    return this.active().filter((g) => !g.skill.agentId);
  }
  disabledNames(agentId: string) {
    return Array.from(this.rows.values())
      .filter((r) => r.deleted === undefined && r.disabledBy.has(agentId))
      .map((r) => r.latest.skill.name)
      .sort();
  }
  setDisabled(agentId: string, names: readonly string[]) {
    const library = this.library();
    const selected = new Set(names);
    if (names.some((name) => !library.some((g) => g.skill.name === name)))
      fail('skill.not_library');
    for (const { skill } of library) {
      const disabled = this.record(skill.id).disabledBy;
      if (selected.has(skill.name)) disabled.add(agentId);
      else disabled.delete(agentId);
    }
  }
  record(id: string) {
    const row = this.rows.get(id);
    if (!row || row.deleted !== undefined) fail('skill.not_found');
    return row;
  }
  get(id: string, version?: number) {
    const row = this.record(id);
    return version === undefined
      ? row.latest
      : (row.versions.find((x) => x.skill.version === version) ?? fail('skill.not_found'));
  }
  editable(id: string) {
    const row = this.get(id);
    if (row.skill.source === 'built-in') fail('skill.built_in_read_only');
    return row;
  }
}

export function textOf({ bytes }: MockFile) {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}
export function reviewSkill({ skill, assets }: Guide): ReviewSkill {
  const { name, title, description, instructions, tools } = skill;
  const files = assets.map((f) => ({
    name: f.name,
    sizeBytes: f.bytes.length,
    script: f.script,
    executable: f.executable,
    sha256: f.blobId.slice(4),
    text: textOf(f),
  }));
  return { name, title, description, instructions, tools, files, secretDetected: false };
}
export function taken(rows: Guide[], name: string, agentId?: string, except?: string) {
  return rows.some(
    ({ skill }) =>
      skill.name === name &&
      skill.id !== except &&
      (!agentId || !skill.agentId || skill.agentId === agentId),
  );
}
export function availableName(rows: Guide[], base: string, agentId?: string) {
  const root =
    base
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'skill';
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? '' : '-' + n;
    const name = root.slice(0, 48 - suffix.length).replace(/-+$/, '') + suffix;
    if (!taken(rows, name, agentId)) return name;
  }
}
function placement(state: MockState, form: InputOf<'skills.create'>['form']) {
  if ((form.scope === 'agent') !== !!form.agentId) fail('skill.invalid');
  return form.agentId ? state.agent(form.agentId).id : undefined;
}
export function checkSkill(rows: Guide[], skill: Skill) {
  if (
    !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(skill.name) ||
    skill.name.length > 48 ||
    !skill.title.trim() ||
    skill.description.trim().length < 12 ||
    skill.instructions.length > 100000
  )
    fail('skill.invalid');
  if (taken(rows, skill.name, skill.agentId, skill.id)) fail('skill.name_taken');
}

function asset(state: MockState, file: UploadRef): Asset {
  const { name, mime, blobId, flags } = file;
  const { bytes } = state.files.blob(blobId);
  const executable = !!flags.executable;
  const script =
    executable ||
    /^scripts\/|\.(?:sh|bash|zsh|fish|ps1|bat|cmd|py|rb|pl|js|mjs|cjs|ts|php|exe|dll|so|dylib)$/i.test(
      name,
    ) ||
    (bytes[0] === 35 && bytes[1] === 33);
  return { name, mime, bytes, blobId, executable, script };
}
function collect(
  state: MockState,
  form: InputOf<'skills.create'>['form'],
  files: InputOf<'skills.create'>['files'] = [],
  prior?: Guide,
) {
  const next = new Map<string, Asset>();
  for (const ref of files) {
    const file = state.files.receipt(ref.uploadId);
    if (file.blobId !== ref.blobId || next.has(file.name)) fail('skill.invalid');
    next.set(file.name, asset(state, file));
  }
  const assets = form.files.map(({ name, sizeBytes }) => {
    if (
      !name ||
      /^skill\.md($|\/)/i.test(name) ||
      name.split(/[\\/]/).some((s) => !s || s === '..' || s === '.')
    )
      fail('skill.invalid');
    const entry = next.get(name) ?? prior?.assets.find((row) => row.name === name);
    if (!entry || entry.bytes.length !== sizeBytes) fail('skill.file_not_found');
    next.delete(name);
    return entry;
  });
  if (next.size || new Set(assets.map((a) => a.name)).size !== assets.length) fail('skill.invalid');
  return assets;
}
export function draft(
  state: MockState,
  { form, files }: InputOf<'skills.create'>,
  prior?: Guide,
): Guide {
  const owner = placement(state, form);
  const assets = collect(state, form, files, prior);
  if (
    assets.length > 50 ||
    assets.some((f) => f.bytes.length > 5 * 1024 * 1024) ||
    assets.reduce((n, f) => n + f.bytes.length, 0) > 20 * 1024 * 1024
  )
    fail('import.too_large');
  const skill: Skill = {
    ...form,
    agentId: owner,
    id: prior?.skill.id ?? state.kernel.newId('skl'),
    source: prior?.skill.source ?? 'custom',
    scriptsTrusted: prior?.skill.scriptsTrusted ?? true,
    version: (prior?.skill.version ?? 0) + 1,
    updatedAt: state.kernel.iso(),
    available: true,
    missingTools: [],
    files: assets.map((f) => ({
      name: f.name,
      sizeBytes: f.bytes.length,
      script: f.script,
      executable: f.executable,
    })),
  };
  checkSkill(state.skills.active(), skill);
  return { skill, assets };
}
export function relocate(
  state: MockState,
  { skill, assets }: Guide,
  target: InputOf<'skills.move'>['placement'],
): Guide {
  const agentId = target.scope === 'agent' ? state.agent(target.agentId).id : undefined;
  const next = { ...skill, scope: target.scope, agentId, updatedAt: state.kernel.iso() };
  checkSkill(state.skills.active(), next);
  return { skill: next, assets };
}
export function reviseDisabledAgents(state: MockState, ids: ReadonlySet<string>) {
  for (const agent of state.agents) {
    if (ids.has(agent.id))
      state.putAgent({ ...agent, disabledSkills: state.skills.disabledNames(agent.id) });
  }
}
export function storeSkill(state: MockState, guide: Guide, author: History['author'] = 'user') {
  const { skill, assets } = guide;
  const { id, version } = skill;
  const history = { version, author, createdAt: skill.updatedAt, note: null };
  const latest = { skill, assets, history };
  const versions = [latest, ...(state.skills.rows.get(id)?.versions ?? [])];
  for (const file of assets) state.files.store(file, id + ':' + version);
  if (versions.length > 100) {
    const [old] = versions.splice(99, 1);
    if (old) state.files.release(id + ':' + old.skill.version);
  }
  replaceSkill(state, latest, versions);
  notifySkills(state, skill);
  return skill;
}

function replaceSkill(state: MockState, latest: Edition, versions: Edition[]) {
  const { skill } = latest;
  const previous = state.skills.rows.get(skill.id);
  const disabledBy = previous && !skill.agentId ? previous.disabledBy : new Set<string>();
  state.skills.rows.set(skill.id, { latest, versions, disabledBy });
  if (previous && (skill.agentId || previous.latest.skill.name !== skill.name))
    reviseDisabledAgents(state, previous.disabledBy);
}
export function notifySkills(state: MockState, skill: Skill) {
  if (skill.agentId) state.kernel.change('agents', skill.agentId, 'invalidate');
  return state.kernel.change('skills', skill.id, 'invalidate');
}
