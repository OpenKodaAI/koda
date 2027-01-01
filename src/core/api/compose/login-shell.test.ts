import { expect, it } from 'vitest';
import { loginShell } from './login-shell';

const only =
  (...paths: string[]) =>
  (path: string) =>
    paths.includes(path);

it.each(['/bin/zsh', '/opt/homebrew/bin/fish', '/usr/bin/ksh', '/bin/bash'])(
  'L05 §5.3 R4067: discovery reads the search path of the user shell %s',
  (shell) => {
    expect(loginShell('darwin', { SHELL: shell }, only(shell, '/bin/bash'))).toBe(shell);
  },
);

it.each([
  ['unset', {}],
  ['relative', { SHELL: 'zsh' }],
  ['missing', { SHELL: '/usr/local/bin/zsh' }],
  ['not a POSIX or fish command line', { SHELL: '/bin/nu' }],
  ['not a shell', { SHELL: '/sbin/nologin' }],
])('L05 §5.3 R4067: a user shell that is %s falls back to bash', (_case, env) => {
  const exists = only('/bin/bash', '/bin/nu', '/sbin/nologin', 'zsh');
  expect(loginShell('darwin', env, exists)).toBe('/bin/bash');
});

it('L05 §5.3 R4067: Windows ignores a SHELL that another tool set', () => {
  const env = { SHELL: '/usr/bin/bash', PATH: 'C:\\pwsh' };
  expect(loginShell('win32', env, only('/usr/bin/bash', 'C:\\pwsh\\pwsh.exe'))).toBe(
    'C:\\pwsh\\pwsh.exe',
  );
});
