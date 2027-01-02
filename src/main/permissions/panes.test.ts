import { describe, expect, it } from 'vitest';
import { OS_PERMISSIONS } from '@koda/contracts/views/permissions';
import { macVersion, paneOf } from './panes';

const pane = (kind: (typeof OS_PERMISSIONS)[number], version: string) =>
  paneOf(kind, version, 'dev.koda.app');

it('reads the version of macOS', () => {
  expect(macVersion('27.3.1')).toEqual({ major: 27, minor: 3 });
  expect(macVersion('15')).toEqual({ major: 15, minor: 0 });
  expect(macVersion('')).toEqual({ major: 0, minor: 0 });
});

describe('the lists that take an app', () => {
  it.each([
    ['13.0', 'drag', 'accessibility', 'screenRecording'],
    ['14.0', 'drag', 'accessibility', 'screenAndAudio'],
    ['26.4.1', 'drag', 'accessibility', 'screenAndAudio'],
    ['27.0', 'drag', 'deviceControl', 'screenAndAudio'],
    ['27.2.1', 'drag', 'deviceControl', 'screenAndAudio'],
    // No drag any more: only the + of the page.
    ['27.3', 'add', 'override', 'screenAndAudio'],
    ['28.0', 'add', 'override', 'screenAndAudio'],
  ])('on macOS %s', (version, way, control, screen) => {
    expect(pane('accessibility', version)).toMatchObject({ way, name: control });
    expect(pane('screen', version)).toMatchObject({ way, name: screen });
  });
});

it('asks for a switch where an app is only after it asked', () => {
  for (const version of ['13.0', '26.1', '27.3'])
    for (const kind of [
      'microphone',
      'files',
      'localNetwork',
      'notifications',
      'loginItem',
    ] as const)
      expect(pane(kind, version).way).toBe('switch');
});

it('opens only pages of the system settings', () => {
  for (const kind of OS_PERMISSIONS)
    for (const url of pane(kind, '26.1').urls)
      expect(url).toMatch(/^x-apple\.systempreferences:com\.apple\./);
  expect(pane('notifications', '26.1').urls).toEqual([
    'x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=dev.koda.app',
  ]);
});

it('opens the address that was seen to work on macOS 27.3', () => {
  for (const version of ['13.0', '27.3'])
    expect(pane('accessibility', version).urls[0]).toBe(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
    );
});

it('has the name of the login items of each system', () => {
  expect(pane('loginItem', '14.5').name).toBe('loginItems');
  expect(pane('loginItem', '15.0').name).toBe('loginItemsAndExtensions');
});
