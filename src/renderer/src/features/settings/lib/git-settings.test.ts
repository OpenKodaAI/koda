import { it, expect } from 'vitest';
import { settingsFromCore, settingsToCore } from './settings-map';
import { settingsDefaults } from './settings-store';

it('L30 AC 20: projects, cleanup and terminal preferences round-trip through L26 settings', () => {
  const values = {
    'git.projectsFolder': '/work/projects',
    'git.autoCleanupWorktrees': '30d',
    'terminal.scrollback': 8000,
  };
  const fields = settingsFromCore(values, settingsDefaults);
  expect(fields).toMatchObject({
    projectsFolder: '/work/projects',
    autoCleanupWorktrees: '30d',
    terminalScrollback: 8000,
  });
  expect(settingsToCore(fields, settingsDefaults)).toEqual(values);
});
