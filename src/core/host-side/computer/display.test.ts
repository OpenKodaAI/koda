import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { FakeClock } from '../../kernel';
import { tempDir } from '../../kernel/testing';
import { createDisplayLook, screenOfUser, type Environment } from './display';
import { environmentsOfUser } from './environments';

describe('the screen of the user of a host', () => {
  it.each<[string, Environment[], ReturnType<typeof screenOfUser>]>([
    ['nobody at the screen', [{}, { XDG_SESSION_TYPE: 'tty' }], null],
    ['the screen of whoever came over SSH', [{ DISPLAY: 'localhost:10.0' }], null],
    ['a program that root started for somebody', [{ DISPLAY: ':0', SUDO_UID: '1000' }], null],
    [
      'a session of X11, with the sign-in of a later program',
      [{ DISPLAY: ':0' }, { DISPLAY: ':0', XAUTHORITY: '/run/user/1/gdm/Xauthority' }],
      { kind: 'x11', display: ':0', xAuthority: '/run/user/1/gdm/Xauthority' },
    ],
    [
      'a path that is none',
      [{ DISPLAY: ':1.0', XAUTHORITY: '.Xauthority' }],
      { kind: 'x11', display: ':1.0', xAuthority: null },
    ],
    [
      'Wayland with its X server',
      [{ DISPLAY: ':0' }, { DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0' }],
      { kind: 'wayland', display: ':0', xAuthority: null },
    ],
  ])('L23 §5.11: %s', (_name, environments, screen) => {
    expect(screenOfUser(environments)).toEqual(screen);
  });

  it('L23 §5.11: is looked for again after a while, not for each call', () => {
    const clock = new FakeClock();
    let env: Environment = {};
    let asked = 0;
    const look = createDisplayLook({
      clock,
      environments: () => ((asked += 1), [env]),
    });
    expect(look()).toBeNull();
    env = { DISPLAY: ':0' };
    expect(look()).toBeNull();
    expect(asked).toBe(1);
    clock.advance(15_000);
    expect(look()).toMatchObject({ kind: 'x11', display: ':0' });
  });

  it.skipIf(process.platform === 'win32')('reads the programs of this user alone', () => {
    const folder = tempDir('koda-proc-');
    onTestFinished(() => folder.cleanup());
    const uid = process.getuid?.() ?? 0;
    for (const [pid, text] of [
      ['1', 'HOME=/x\0DISPLAY=:7\0TOKEN=canary\0'],
      ['2', ''],
      ['self', 'DISPLAY=:8\0'],
    ] as const) {
      mkdirSync(join(folder.path, pid));
      writeFileSync(join(folder.path, pid, 'environ'), text);
    }
    expect([...environmentsOfUser(uid, folder.path)]).toEqual([{ DISPLAY: ':7' }]);
    expect([...environmentsOfUser(uid + 1, folder.path)]).toEqual([]);
    expect([...environmentsOfUser(uid, join(folder.path, 'none'))]).toEqual([]);
  });
});
