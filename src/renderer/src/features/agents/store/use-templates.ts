import { useMemo } from 'react';
import type { AgentTemplate } from '@/domain';
import { toTemplateView, useQuery, type Resource } from '@/services';
import { TEMPLATES_INPUT } from './templates-store';

/** The user's saved templates (`agents.templates`, L30 §5.9 row 10), newest first. */
export function useTemplates(): Resource<AgentTemplate[]> {
  const { status, data, error } = useQuery('agents.templates', TEMPLATES_INPUT);
  return useMemo<Resource<AgentTemplate[]>>(() => {
    if (status === 'ready' && data) {
      const views = data.map(toTemplateView);
      views.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
      return { status: 'ready', data: views, error: undefined };
    }
    if (status === 'error' && error) return { status: 'error', data: undefined, error };
    return { status: 'loading', data: undefined, error: undefined };
  }, [status, data, error]);
}
