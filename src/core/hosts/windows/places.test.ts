import { describe, expect, it } from 'vitest';
import { isWindowsPath, placeOf, transferPath } from './places';

describe('paths of a Windows host (L24b §5.30)', () => {
  it('takes a path on a drive in every spelling', () => {
    expect(placeOf('c:/Users/ada/a b/ção.txt')).toBe('C:\\Users\\ada\\a b\\ção.txt');
    expect(placeOf('C:\\a\\.\\b\\..\\c\\')).toBe('C:\\a\\c');
    expect(placeOf('D:\\')).toBe('D:\\');
    expect(transferPath('C:\\a\\b')).toBe('/C:/a/b');
    for (const name of ['console', 'nulls', 'com', 'com10', 'a.con', '.env', 'lpt'])
      expect(placeOf(`C:\\${name}`)).toBe(`C:\\${name}`);
  });

  it('refuses what Windows takes for something else', () => {
    const names = [
      ...['nul', 'NUL.txt', 'con .txt', 'Com1', 'LPT¹.log', 'CONIN$', 'aux'],
      ...['x:stream', 'x::$DATA', 'dot.', 'space ', 'a?b', 'a*b', 'a<b', 'a"b', 'a|b', 'a\u0001b'],
    ];
    for (const path of [
      ...names.flatMap((name) => [`C:\\d\\${name}`, `C:\\${name}\\x`]),
      ...['\\\\server\\share\\x', '\\\\?\\C:\\x', '\\\\.\\pipe\\x', '//server/share'],
      ...['relative', 'C:relative', '/etc/passwd', '\\x', '', 'C:'],
      'C:\\' + 'x'.repeat(5_000),
    ])
      expect(() => placeOf(path), path.slice(0, 40)).toThrow(
        expect.objectContaining({ code: 'guardrail.invalid_path' }),
      );
  });

  it('knows whose path it is', () => {
    expect(['C:\\a', 'c:/a', '\\\\s\\x'].every(isWindowsPath)).toBe(true);
    expect(['/a', '/C:/a', 'C:a', 'a\\b'].some(isWindowsPath)).toBe(false);
  });
});
