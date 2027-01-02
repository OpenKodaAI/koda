import { expect, it } from 'vitest';
import { bundleOf } from './bundle';

const at = (app: string, more = {}) =>
  bundleOf({
    executable: `${app}/Contents/MacOS/Koda`,
    packaged: true,
    writable: () => true,
    ...more,
  });

it('finds the app around its program', () => {
  expect(at('/Applications/Koda.app')).toEqual({
    path: '/Applications/Koda.app',
    name: 'Koda',
    place: 'installed',
  });
});

it('says that a build of a developer is another app', () => {
  const electron = '/koda/node_modules/electron/dist/Electron.app';
  expect(at(electron, { packaged: false })).toMatchObject({
    name: 'Electron',
    place: 'development',
  });
});

it('knows an app that macOS runs from a hidden copy', () => {
  const path = '/private/var/folders/x/T/AppTranslocation/0F-1/d/Koda.app';
  expect(at(path).place).toBe('copy');
});

it('knows a disk image, and an external disk that is none', () => {
  const asked: string[] = [];
  const writable = (folder: string) => {
    asked.push(folder);
    return false;
  };
  expect(at('/Volumes/Koda 1.0/Koda.app', { writable }).place).toBe('image');
  expect(asked).toEqual(['/Volumes/Koda 1.0']);
  expect(at('/Volumes/Work/Apps/Koda.app').place).toBe('installed');
});
