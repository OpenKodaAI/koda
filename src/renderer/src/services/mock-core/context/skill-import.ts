import type { Skill } from '@koda/contracts/entities/skills';
import type { InputOf } from '../../procedures';
import type { MockState } from '../state';
import { fail, result } from '../kernel';
import {
  availableName,
  checkSkill,
  reviewSkill,
  storeSkill,
  taken,
  type Guide,
} from './skill-library';
import type { ContextHandlers } from './types';

type PickSkill = InputOf<'skills.importCommit'>['picks'][number];
export function prepareSkills(
  state: MockState,
  source: Guide[],
  picks: PickSkill[],
  futureAgent?: Skill['agentId'],
) {
  const rows: Guide[] = state.skills.active();
  const known = new Map(source.map((s) => [s.skill.name, s]));
  return picks.map(({ name, placement, rename, trustScripts }) => {
    const guide = known.get(name);
    if (!guide) fail('import.invalid');
    known.delete(name);
    const agentId =
      placement.scope === 'agent' ? (futureAgent ?? state.agent(placement.agentId).id) : undefined;
    const skill: Skill = {
      ...guide.skill,
      name: rename ?? name,
      scope: placement.scope,
      agentId,
      id: state.kernel.newId('skl'),
      version: 1,
      source: 'imported',
      scriptsTrusted: trustScripts,
      updatedAt: state.kernel.iso(),
    };
    checkSkill(rows, skill);
    const row = { skill, assets: guide.assets };
    rows.push(row);
    return row;
  });
}
export const skillImportHandlers = {
  'skills.export': ({ ids }, { state, kernel }) => {
    const guides = [...new Set(ids)].map((id) => state.skills.get(id));
    const path = state.skills.packages.publish(state, 'skills.zip', guides);
    return result(path, kernel.head);
  },
  'skills.importStage': ({ grant }, ctx) => {
    const { skills } = ctx.state;
    const guides = skills.packages.read(ctx, grant);
    if (guides.length > 20) fail('import.too_large');
    const importId = skills.stages.add(ctx, guides);
    const rows = skills.active();
    const reviews = guides.map((guide) => {
      const review = reviewSkill(guide);
      if (taken(rows, review.name)) review.suggestedName = availableName(rows, review.name);
      return review;
    });
    return result({ importId, skills: reviews }, ctx.kernel.head);
  },
  'skills.importCommit': ({ importId, picks }, ctx) => {
    const { skills } = ctx.state;
    const pending = skills.stages.get(ctx, importId);
    const next = prepareSkills(ctx.state, pending, picks);
    const added = next.map((guide) => storeSkill(ctx.state, guide, 'import'));
    skills.stages.rows.delete(importId);
    return result(added, ctx.kernel.head);
  },
} satisfies ContextHandlers;
