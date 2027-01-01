import { expect, it } from 'vitest';
import { builtInDenylist } from '../paths/denylist';
import { resolvePath } from '../paths/resolve';
import { isDenylisted } from '../paths/scope';
import { hostMachine } from './host-machine';

const HOME = 'C:\\Users\\ada';

it('L09 §5.9: a Windows host has its own rules for paths, whatever this computer is', () => {
  const machine = hostMachine(
    {
      home: HOME,
      os: 'win32',
      links: [[`${HOME}\\work`, 'D:\\work']],
      denylist: builtInDenylist(HOME, 'win32', `${HOME}/.koda`, { APPDATA: 'E:\\Roaming' }),
    },
    () => false,
  );
  expect(machine).toMatchObject({ flavour: 'win32', caseInsensitive: true });
  expect(machine.realpath?.('c:/users/ADA/work/a.txt')).toBe('D:\\work/a.txt');
  expect(machine.realpath?.(`${HOME}\\workshop\\a.txt`)).toBe(`${HOME}\\workshop\\a.txt`);

  const denied = (path: string) => {
    const real = resolvePath(path, {
      cwd: `${HOME}\\koda`,
      flavour: 'win32',
      ...(machine.realpath ? { realpath: machine.realpath } : {}),
    });
    const denylist = [...(machine.denylist?.() ?? [])];
    return isDenylisted(real, { cwd: HOME, read: [], write: [], denylist, caseInsensitive: true });
  };
  for (const path of [
    'c:\\users\\ADA\\.SSH\\id_ed25519',
    'C:/Users/ada/.aws/credentials',
    'e:\\roaming\\Mozilla\\Firefox\\x',
    `${HOME}\\AppData\\Local\\Google\\Chrome\\User Data\\Default`,
    `${HOME}\\.koda\\n`,
  ])
    expect(denied(path), path).toBe(true);
  expect(denied('notes.txt')).toBe(false);
  for (const odd of ['notes.txt:hidden', '\\\\?\\C:\\Users\\ada\\.ssh', 'nul'])
    expect(() => denied(odd), odd).toThrow(
      expect.objectContaining({ code: 'guardrail.invalid_path' }),
    );
});
