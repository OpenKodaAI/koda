import { ListChecks, Settings2, SquarePlus } from 'lucide-react';
import type { FeatureManifest } from '@/shared/feature';
import en from './i18n/en.json';
import { routes } from './routes';
import { useTasksView } from './store/view-store';
import workflowEn from './workflow/i18n/en.json';

export const tasksFeature: FeatureManifest = {
  id: 'tasks',
  routes: routes,
  // The workflow settings keep their strings in their own files, under `tasks:workflow.*`.
  locales: { en: { ...en, workflow: workflowEn } },
  commands: [
    {
      id: 'tasks.go',
      titleKey: 'commands.go',
      group: 'navigation',
      icon: ListChecks,
      keywords: ['board', 'kanban', 'todo', 'tarefas'],
      run: ({ navigate }) => navigate('/tasks'),
    },
    {
      id: 'tasks.new',
      titleKey: 'commands.new',
      group: 'create',
      icon: SquarePlus,
      keywords: ['task', 'todo', 'issue', 'tarefa'],
      run: ({ navigate }) => {
        navigate('/tasks');
        useTasksView.getState().setNewTaskOpen(true);
      },
    },
    {
      id: 'tasks.workflow',
      // Resolved in the `tasks` namespace, so the workflow files can own the title.
      titleKey: 'workflow.command',
      group: 'navigation',
      icon: Settings2,
      keywords: ['workflow', 'states', 'statuses', 'labels', 'automations', 'fluxo', 'estados'],
      run: ({ navigate }) => navigate('/tasks/workflow'),
    },
  ],
};
