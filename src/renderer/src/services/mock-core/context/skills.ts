import type { Skill } from '@koda/contracts/entities/skills';
import type { InputOf } from '../../procedures';
import { paginate } from '../handlers/lists';
import { fail, result } from '../kernel';
import type { MockState } from '../state';
import type { ContextHandlers } from './types';
import {
  availableName,
  checkSkill,
  draft,
  notifySkills,
  relocate,
  reviseDisabledAgents,
  storeSkill,
  textOf,
  type Guide,
} from './skill-library';

function required(state: MockState, skill: Skill, agentId = skill.agentId) {
  const grants = agentId ? state.agent(agentId).tools : [];
  return skill.tools.map((integrationId) => ({
    integrationId,
    connected: state.skills.connected.has(integrationId),
    granted: grants.some((g) => g.integrationId === integrationId && g.access !== 'off'),
  }));
}
function view(state: MockState, skill: Skill, agentId = skill.agentId) {
  const missingTools = required(state, skill, agentId)
    .filter((t) => !t.connected || !t.granted)
    .map((t) => t.integrationId);
  return { ...skill, missingTools, available: !missingTools.length };
}
function saved(state: MockState, guide: Guide) {
  const skill = storeSkill(state, guide);
  return result(view(state, skill), state.kernel.head);
}
function saveForm(state: MockState, input: InputOf<'skills.create'>, prior?: Guide) {
  const next = draft(state, input, prior);
  const reply = saved(state, next);
  for (const file of input.files ?? []) state.files.cancel(file.uploadId);
  if (prior?.skill.agentId && prior.skill.agentId !== next.skill.agentId)
    state.kernel.change('agents', prior.skill.agentId, 'invalidate');
  return result(reply.value, state.kernel.head);
}
function enabled(state: MockState, skill: Skill, agentId: string) {
  return skill.agentId
    ? agentId === skill.agentId
    : !state.skills.record(skill.id).disabledBy.has(agentId);
}
export function skillCommands(state: MockState, agentId: NonNullable<Skill['agentId']>) {
  const order = (skill: Skill) => (skill.agentId ? 0 : skill.source === 'built-in' ? 2 : 1);
  return state.skills
    .active()
    .filter(
      ({ skill, userInvocable }) =>
        userInvocable !== false &&
        enabled(state, skill, agentId) &&
        view(state, skill, agentId).available,
    )
    .sort((a, b) => order(a.skill) - order(b.skill) || a.skill.name.localeCompare(b.skill.name))
    .map(({ skill: { id, name, description } }) => ({
      id,
      name: '/' + name,
      description: description.slice(0, 200).replace(/[\uD800-\uDBFF]$/, ''),
    }));
}
function setEnabled(state: MockState, skill: Skill, agentId: string, on: boolean) {
  if (skill.agentId) fail('skill.not_library');
  const agent = state.agent(agentId);
  const disabled = state.skills.record(skill.id).disabledBy;
  if (enabled(state, skill, agentId) === on) return state.kernel.head;
  if (on) disabled.delete(agentId);
  else disabled.add(agentId);
  state.putAgent({ ...agent, disabledSkills: state.skills.disabledNames(agent.id) });
  return notifySkills(state, skill);
}
function copy(
  state: MockState,
  source: Guide,
  placement: InputOf<'skills.move'>['placement'],
  suffix: string,
  title: string,
) {
  const agentId = placement.scope === 'agent' ? placement.agentId : undefined;
  const name = availableName(state.skills.active(), source.skill.name + '-' + suffix, agentId);
  const skill = {
    ...source.skill,
    name,
    title,
    source: 'custom' as const,
    id: state.kernel.newId('skl'),
    version: 1,
  };
  const next = relocate(state, { skill, assets: source.assets }, placement);
  const { value } = saved(state, next);
  if (!source.skill.agentId && agentId) setEnabled(state, source.skill, agentId, false);
  return result(value, state.kernel.head);
}
function list(state: MockState, input: InputOf<'skills.list'>) {
  const { agentId, scope, query } = input;
  const items = state.skills
    .active()
    .map((e) => e.skill)
    .filter(
      (s) =>
        !scope ||
        (scope === 'built-in'
          ? s.source === 'built-in'
          : s.source !== 'built-in' && s.scope === scope),
    )
    .filter((s) => !agentId || s.agentId === agentId)
    .filter(
      (s) =>
        !query ||
        [s.name, s.title, s.description].join(' ').toLowerCase().includes(query.toLowerCase()),
    )
    .map((s) => view(state, s, s.agentId));
  return paginate(items, input, 500, 500);
}
export const skillHandlers = {
  'skills.list': (input, { state }) => list(state, input),
  'skills.get': ({ id, version, approvalId }, { state }) => {
    if (approvalId) fail('skill.not_found');
    const { skill } = state.skills.get(id, version);
    const { versions, latest } = state.skills.record(id);
    return {
      ...view(state, skill),
      scriptsTrusted: skill.version === latest.skill.version && skill.scriptsTrusted,
      versions: versions.map((e) => e.history),
      externalEdits: [...state.skills.external]
        .filter(([, edit]) => edit.skill.id === id)
        .map(([root, edit]) => ({
          root,
          version: edit.skill.version,
          detectedAt: edit.skill.updatedAt,
        })),
      required: required(state, skill),
    };
  },
  'skills.file': ({ id, path, version, approvalId }, { state }) => {
    if (approvalId) fail('skill.not_found');
    const file = state.skills.get(id, version).assets.find((f) => f.name === path);
    if (!file) fail('skill.file_not_found');
    const text = file.bytes.length <= 262144 ? textOf(file) : undefined;
    return text === undefined ? { blobUrl: 'koda-blob://' + file.blobId } : { text };
  },
  'skills.effective': ({ agentId }, { state }) => {
    const agent = state.agent(agentId);
    return state.skills
      .active()
      .filter((row) => enabled(state, row.skill, agent.id))
      .map((row) => {
        const skill = view(state, row.skill, agent.id);
        return { skill, available: skill.available, missingTools: skill.missingTools };
      });
  },
  'skills.usage': ({ id }, { state }) => {
    const { skill } = state.skills.get(id);
    return {
      agentIds: state.agents
        .filter(
          (agent) => enabled(state, skill, agent.id) && view(state, skill, agent.id).available,
        )
        .map((a) => a.id)
        .sort(),
    };
  },
  'skills.create': (input, { state }) => saveForm(state, input),
  'skills.update': (input, { state }) => {
    const current = state.skills.editable(input.id);
    if (current.skill.version !== input.baseVersion) fail('db.conflict');
    return saveForm(state, input, current);
  },
  'skills.restoreVersion': ({ id, version }, { state, kernel }) => {
    const now = state.skills.editable(id);
    const old = state.skills.get(id, version);
    const same =
      now.assets.length === old.assets.length &&
      now.assets.every(
        (file, i) => file.blobId === old.assets[i]?.blobId && file.name === old.assets[i]?.name,
      );
    const skill = {
      ...old.skill,
      agentId: now.skill.agentId,
      scope: now.skill.scope,
      scriptsTrusted: now.skill.scriptsTrusted && same,
      version: now.skill.version + 1,
      updatedAt: kernel.iso(),
    };
    checkSkill(state.skills.active(), skill);
    return saved(state, { skill, assets: old.assets });
  },
  'skills.duplicate': ({ id }, { state }) => {
    const source = state.skills.get(id);
    const { agentId, title } = source.skill;
    return copy(
      state,
      source,
      agentId ? { scope: 'agent', agentId } : { scope: 'global' },
      'copy',
      title,
    );
  },
  'skills.copy': ({ id, placement, suffix, title }, { state }) =>
    copy(state, state.skills.get(id), placement, suffix, title),
  'skills.move': ({ id, placement }, { state, kernel }) => {
    const source = state.skills.editable(id);
    const { skill } = relocate(state, source, placement);
    if (source.skill.agentId) kernel.change('agents', source.skill.agentId, 'invalidate');
    if (skill.agentId === source.skill.agentId)
      return result(view(state, source.skill), kernel.head);
    return saved(state, {
      skill: { ...skill, version: source.skill.version + 1 },
      assets: source.assets,
    });
  },
  'skills.setEnabled': ({ agentId, skillId, enabled: on }, { state }) =>
    result({ ok: true as const }, setEnabled(state, state.skills.get(skillId).skill, agentId, on)),
  'skills.delete': ({ id }, { state, kernel }) => {
    const { skill } = state.skills.editable(id);
    const record = state.skills.record(id);
    record.deleted = kernel.now();
    reviseDisabledAgents(state, record.disabledBy);
    return result({ ok: true as const }, notifySkills(state, skill));
  },
  'skills.restore': ({ id }, { state, kernel }) => {
    const record = state.skills.rows.get(id);
    if (record?.deleted === undefined || kernel.now() - record.deleted > 86400000)
      fail('skill.not_found');
    const { skill } = record.latest;
    checkSkill(state.skills.active(), skill);
    delete record.deleted;
    reviseDisabledAgents(state, record.disabledBy);
    return result({ ok: true as const }, notifySkills(state, skill));
  },
  'skills.trustScripts': ({ id, version }, { state }) => {
    const { skill, assets } = state.skills.editable(id);
    if (version !== skill.version) fail('db.conflict');
    for (const asset of assets) state.files.blob(asset.blobId);
    skill.scriptsTrusted = true;
    return result(view(state, skill), notifySkills(state, skill));
  },
  'skills.resolveExternalEdit': ({ skillId, root, accept }, { state, kernel }) => {
    const current = state.skills.editable(skillId);
    const pending = state.skills.external.get(root);
    if (pending?.skill.id !== skillId) fail('skill.not_found');
    const skill = {
      ...current.skill,
      instructions: pending.skill.instructions,
      version: current.skill.version + 1,
      scriptsTrusted: false,
      updatedAt: kernel.iso(),
      files: pending.skill.files,
    };
    if (accept) storeSkill(state, { skill, assets: pending.assets }, 'external');
    state.skills.external.delete(root);
    const kept = accept ? skill : current.skill;
    return result(view(state, kept), notifySkills(state, kept));
  },
} satisfies ContextHandlers;
