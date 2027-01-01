import { useCallback } from 'react';
import { useSearchParams } from 'react-router';

export const workflowTabs = ['statuses', 'labels', 'automations'] as const;
export type WorkflowTab = (typeof workflowTabs)[number];

function isTab(value: string | null): value is WorkflowTab {
  return workflowTabs.includes(value as WorkflowTab);
}

/** The open tab lives in the URL (`?tab=labels`) so it survives reloads and can be linked. */
export function useWorkflowTab(): [WorkflowTab, (tab: WorkflowTab) => void] {
  const [params, setParams] = useSearchParams();
  const value = params.get('tab');
  const tab: WorkflowTab = isTab(value) ? value : 'statuses';
  const setTab = useCallback(
    (next: WorkflowTab) =>
      setParams(
        (current) => {
          const copy = new URLSearchParams(current);
          if (next === 'statuses') copy.delete('tab');
          else copy.set('tab', next);
          return copy;
        },
        { replace: true },
      ),
    [setParams],
  );
  return [tab, setTab];
}
