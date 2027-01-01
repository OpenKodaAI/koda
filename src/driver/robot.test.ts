import { describe, expect, it } from 'vitest';
import { robotDevice, type Robot } from './robot';

function fakeRobot() {
  const calls: unknown[][] = [];
  const note =
    (name: string) =>
    (...args: unknown[]) =>
      void calls.push([name, ...args]);
  const robot: Robot = {
    dragMouse: note('dragMouse'),
    getMousePos: () => ({ x: 1, y: 2 }),
    keyTap: note('keyTap'),
    keyToggle: note('keyToggle'),
    mouseClick: note('mouseClick'),
    mouseToggle: note('mouseToggle'),
    moveMouse: note('moveMouse'),
    scrollMouse: note('scrollMouse'),
    setKeyboardDelay: () => undefined,
    setMouseDelay: () => undefined,
    unicodeTap: note('unicodeTap'),
  };
  return { robot, calls };
}

describe('robotDevice', () => {
  it.each([
    ['linux', [-2, -3]],
    ['win32', [-240, -360]],
    ['darwin', [-240, -360]],
  ])('scrolls down and right for positive numbers on %s', (platform, expected) => {
    const { robot, calls } = fakeRobot();
    robotDevice(robot, platform).scroll(240, 360);
    expect(calls).toEqual([['scrollMouse', ...expected]]);
  });

  it('turns a small scroll on X11 into one notch, and none into none', () => {
    const { robot, calls } = fakeRobot();
    robotDevice(robot, 'linux').scroll(0, 5);
    expect(calls).toEqual([['scrollMouse', 0, -1]]);
  });

  it('sends both halves of a character above 16 bits where the system takes UTF-16', async () => {
    const { robot, calls } = fakeRobot();
    await robotDevice(robot, 'win32').character('😀');
    expect(calls).toEqual([
      ['unicodeTap', 0xd83d],
      ['unicodeTap', 0xde00],
    ]);
  });

  it('gives a line break the key it has', async () => {
    const { robot, calls } = fakeRobot();
    const device = robotDevice(robot, 'linux', {
      expect: () => undefined,
      type: () => Promise.reject(new Error('no')),
    });
    await device.character('\n');
    await device.character('\t');
    expect(calls).toEqual([
      ['keyTap', 'enter'],
      ['keyTap', 'tab'],
    ]);
  });

  it('lets every button and every modifier go', () => {
    const { robot, calls } = fakeRobot();
    robotDevice(robot, 'linux').releaseAll();
    expect(calls.map(([, ...args]) => args.join(' '))).toEqual([
      'up left',
      'up right',
      'up middle',
      ...['shift', 'right_shift', 'control', 'right_control', 'alt', 'right_alt', 'command'].map(
        (key) => `${key} up`,
      ),
    ]);
  });

  it('counts the clicks inside the event only on macOS', () => {
    const mac = fakeRobot();
    robotDevice(mac.robot, 'darwin').click('left', 2);
    expect(mac.calls).toEqual([
      ['mouseClick', 'left', false],
      ['mouseClick', 'left', true],
    ]);
    const other = fakeRobot();
    robotDevice(other.robot, 'win32').click('right', 1);
    expect(other.calls).toEqual([
      ['mouseToggle', 'down', 'right'],
      ['mouseToggle', 'up', 'right'],
    ]);
  });
});
