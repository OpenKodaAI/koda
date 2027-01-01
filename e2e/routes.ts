/** The parts of an agent's page, after the first one. */
const AGENT = [
  ...['identity', 'instructions', 'model', 'memory', 'knowledge', 'tools', 'skills', 'routines'],
  ...['artifacts', 'storage', 'permissions', 'danger'],
];
/** The parts of the settings that have no line of their own below. */
const SETTINGS = [
  ...['general', 'language', 'notifications', 'shortcuts', 'providers', 'integrations', 'agents'],
  ...['tasks', 'automations', 'memory', 'safety', 'remote', 'hosts', 'labs', 'privacy', 'about'],
];

/** Every screen worth looking at. Used by the smoke test, the axe passes and the screenshot run. */
export const routes: { name: string; path: string }[] = [
  { name: 'home', path: '/home' },
  { name: 'chat-channel', path: '/chat/launch' },
  { name: 'chat-dm', path: '/chat/dm-nova' },
  { name: 'chat-rich', path: '/chat/dm-rune' },
  { name: 'chat-session', path: '/chat/s-eu-promo' },
  { name: 'inbox', path: '/inbox' },
  { name: 'agents', path: '/agents' },
  { name: 'agent-new', path: '/agents/new' },
  { name: 'agent-editor', path: '/agents/nova' },
  ...AGENT.map((part) => ({ name: `agent-${part}`, path: `/agents/nova?section=${part}` })),
  { name: 'skill-library', path: '/agents/skills' },
  { name: 'tasks', path: '/tasks' },
  { name: 'task-detail', path: '/tasks/task-1' },
  { name: 'tasks-workflow', path: '/tasks/workflow' },
  { name: 'automations', path: '/automations' },
  { name: 'automation-detail', path: '/automations/auto-1' },
  { name: 'integrations', path: '/integrations' },
  { name: 'providers', path: '/providers' },
  { name: 'code', path: '/code' },
  { name: 'code-changes', path: '/code/acme-web/changes/wt-checkout' },
  { name: 'code-changes-internal', path: '/code/acme-internal/changes/wt-eu-promo' },
  { name: 'code-pulls', path: '/code/acme-web/pulls' },
  { name: 'code-pull', path: '/code/acme-web/pulls/412' },
  { name: 'code-issues', path: '/code/acme-web/issues' },
  { name: 'code-pipelines', path: '/code/acme-web/pipelines' },
  { name: 'code-pipeline', path: '/code/acme-web/pipelines/pipe-1' },
  { name: 'code-terminal', path: '/code/acme-web/terminal' },
  { name: 'reports', path: '/reports' },
  { name: 'settings', path: '/settings' },
  { name: 'settings-appearance', path: '/settings/appearance' },
  { name: 'settings-git', path: '/settings/git' },
  ...SETTINGS.map((part) => ({ name: `settings-${part}`, path: `/settings/${part}` })),
  { name: 'welcome', path: '/welcome' },
  { name: 'design-system', path: '/_ds' },
];
