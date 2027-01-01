import { useEffect, useMemo } from 'react';
import { legacyEntityId, usePagedQuery } from '@/services';
import type { Skill } from '@/domain';
export function skillView(skill: Skill): Skill {
  return skill.agentId ? { ...skill, agentId: legacyEntityId(skill.agentId) } : skill;
}
export function useSkillLibrary() {
  const { status, items, hasMore, fetchNext, refetch, refetching, error } = usePagedQuery(
    'skills.list',
    {
      limit: 500,
    },
  );
  const skills = useMemo(() => items.map(skillView), [items]);
  useEffect(() => {
    if (hasMore && !refetching && !error) void fetchNext();
  }, [hasMore, refetching, error, fetchNext, items]);
  return {
    skills,
    ready: status === 'ready' && !hasMore,
    unavailable: !!error || status === 'unavailable' || status === 'error',
    refetch,
  };
}
