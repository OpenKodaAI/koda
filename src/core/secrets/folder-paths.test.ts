import * as nodePath from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  isForbiddenFolder,
  isWithin,
  pathApi,
  resolvedForCheck,
  stripTrailing,
} from './folder-paths';

/** The path rules of folder trust (L03 §5.13) on each platform's path API, run on any machine. */
describe('folder trust paths per platform (L03 §5.13)', () => {
  const win = pathApi('win32');
  const posix = pathApi('linux');

  it('picks the win32 API on Windows only', () => {
    expect(win).toBe(nodePath.win32);
    expect(pathApi('darwin')).toBe(nodePath.posix);
    expect(posix).toBe(nodePath.posix);
  });

  it('strips trailing separators but never a root', () => {
    expect(stripTrailing('C:\\Code\\app\\', win)).toBe('C:\\Code\\app');
    expect(stripTrailing('C:\\Code\\app/', win)).toBe('C:\\Code\\app');
    expect(stripTrailing('C:\\', win)).toBe('C:\\');
    expect(stripTrailing('\\\\server\\share\\', win)).toBe('\\\\server\\share\\');
    expect(stripTrailing('/home/ada/code//', posix)).toBe('/home/ada/code');
    expect(stripTrailing('/', posix)).toBe('/');
  });

  it('isWithin folds case on Windows only and needs a separator boundary', () => {
    expect(isWithin('C:\\Code\\App', 'c:\\code\\app\\src\\x.ts', win)).toBe(true);
    expect(isWithin('C:\\Code\\App', 'C:\\Code\\App-other', win)).toBe(false);
    expect(isWithin('D:\\', 'd:\\anything', win)).toBe(true);
    expect(isWithin('/home/ada/App', '/home/ada/app/src', posix)).toBe(false);
    expect(isWithin('/home/ada/app', '/home/ada/app/src', posix)).toBe(true);
    expect(isWithin('/home/ada/app', '/home/ada/app-other', posix)).toBe(false);
  });

  it('forbids roots, the home and above, the data dir both ways and system folders', () => {
    const winCtx = {
      home: 'C:\\Users\\Ada',
      dataDirs: ['C:\\Users\\Ada\\AppData\\Roaming\\Koda'],
      api: win,
    };
    for (const path of [
      'C:\\',
      'D:\\',
      'C:\\Users',
      'c:\\users\\ada',
      'C:\\Users\\Ada\\AppData\\Roaming\\Koda\\blobs',
      'C:\\Users\\Ada\\AppData',
      'D:\\Windows\\System32',
      'C:\\Program Files (x86)\\Tool',
    ]) {
      expect(isForbiddenFolder(path, winCtx), path).toBe(true);
    }
    expect(isForbiddenFolder('C:\\Users\\Ada\\code\\app', winCtx)).toBe(false);

    const posixCtx = { home: '/Users/ada', dataDirs: ['/Users/ada/.koda'], api: posix };
    for (const path of ['/', '/Users', '/Users/ada', '/Users/ada/.koda/x', '/private/etc/ssh']) {
      expect(isForbiddenFolder(path, posixCtx), path).toBe(true);
    }
    expect(isForbiddenFolder('/Users/ada/code/app', posixCtx)).toBe(false);
  });

  it('a path that is not absolute for the platform never resolves', () => {
    expect(resolvedForCheck('code\\app', win)).toBeUndefined();
    expect(resolvedForCheck('C:code\\app', win)).toBeUndefined();
    expect(resolvedForCheck('code/app', posix)).toBeUndefined();
    expect(resolvedForCheck('C:\\Code\\app', posix)).toBeUndefined();
  });
});
