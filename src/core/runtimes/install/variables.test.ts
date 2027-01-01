import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { hasPowerShell } from '../../../../test/fake-windows';
import { withVariables } from './variables';

const env = { CODEX_HOME: "C:\\Users\\o'na \u2019x\\cli", HOME: 'C:\\a b' };
const print =
  'console.log(JSON.stringify([process.env.CODEX_HOME,process.env.HOME,process.argv.slice(1)]));process.exit(7)';

it('L05 §5.14.6: leaves a command alone that needs no variable', () => {
  expect(withVariables('win32', {}, ['C:\\codex.exe', 'login'])).toEqual([
    'C:\\codex.exe',
    'login',
  ]);
});

it.runIf(process.platform === 'linux')('L05 §5.14.6: sets the folder of a login on Linux', () => {
  const [file, ...args] = withVariables('linux', env, [process.execPath, '-e', print, 'login']);
  const { status, stdout } = spawnSync(file, args, { encoding: 'utf8' });
  expect(JSON.parse(stdout)).toEqual([env.CODEX_HOME, env.HOME, ['login']]);
  expect(status).toBe(7);
});

it.runIf(hasPowerShell)(
  'L05 §5.14.6: sets the folder of a login on Windows, whatever its name holds, and keeps the code',
  { timeout: 60_000 },
  () => {
    // The quotes of a program are the business of another version of PowerShell.
    const word = "it's $HOME `x";
    const [file, ...args] = withVariables('win32', env, [process.execPath, '-e', print, word]);
    expect(file).toBe('powershell.exe');
    const { status, stdout } = spawnSync('pwsh', args, { encoding: 'utf8' });
    expect(JSON.parse(stdout)).toEqual([env.CODEX_HOME, env.HOME, [word]]);
    expect(status).toBe(7);
  },
);
