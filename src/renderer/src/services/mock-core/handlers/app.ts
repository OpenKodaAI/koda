import { fail, optionalKey, result, str } from '../kernel';
import { MOCK_SETTINGS_ENV } from '../settings-defaults';
import { MOCK_SYSTEM_INFO } from './system';
import type { MockHandlers } from './types';

const PURPOSE_KEYS: Record<string, string> = {
  workspace: 'workspaceFolder',
  worktrees: 'git.worktreePath',
  projects: 'git.projectsFolder',
};

/** Folders the browser stand-in for the OS dialog offers, in turn (a browser has no picker). */
const PICKS = ['Koda', 'Projects/acme', 'Developer/koda-workspace'];

/**
 * `app.chooseFolder` (L26 §3): the Core opens the OS folder dialog at the current value and
 * returns the chosen path without storing it. The mock answers as if the user picked the next of
 * `PICKS` after the current value.
 */
export const appHandlers: MockHandlers = {
  'app.about': () => ({
    version: MOCK_SYSTEM_INFO.coreVersion,
    commit: null,
    buildDate: null,
    channel: 'mock',
    signingTrack: 'unsigned',
    updateMode: 'off',
    electron: null,
    chromium: null,
    node: MOCK_SYSTEM_INFO.node,
    os: MOCK_SYSTEM_INFO.platform,
    arch: 'unknown',
    contractVersion: MOCK_SYSTEM_INFO.contractVersion,
    schemaVersion: MOCK_SYSTEM_INFO.schemaHead,
    dataDir: MOCK_SYSTEM_INFO.dataDir,
    logsDir: `${MOCK_SYSTEM_INFO.dataDir}/logs`,
    crashDir: `${MOCK_SYSTEM_INFO.dataDir}/crashes`,
  }),
  'app.revealPath': () => fail('core.no_host', 'app.revealPath'),
  'app.chooseFolder': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'app.chooseFolder', () => {
      const key = PURPOSE_KEYS[str(input, 'purpose')];
      if (!key) fail('rpc.invalid_input', 'purpose');
      const home = String(MOCK_SETTINGS_ENV.homeDir);
      const paths = PICKS.map((pick) => `${home}/${pick}`);
      const current = paths.indexOf(String(ctx.state.setting(key)));
      const path = paths[(current + 1) % paths.length] ?? home;
      return result({ path }, ctx.kernel.head);
    }),
};
