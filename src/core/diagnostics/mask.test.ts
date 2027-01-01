import { describe, expect, it } from 'vitest';
import { homeMask, spelledHome } from './mask';

describe('home mask', () => {
  it('L29 AC 15: the home folder of macOS and Linux is ~, and another person stays another', () => {
    const mask = homeMask(['/home/ana', '/data/people/ana/']);
    expect(mask('open /home/ana/work/x.ts and /home/ana.')).toBe('open ~/work/x.ts and ~.');
    expect(mask('file:///data/people/ana/a%20b')).toBe('file://~/a%20b');
    expect(mask('/home/anabel/x /home/ana-2/x /home/ana_b')).toBe(
      '/home/anabel/x /home/ana-2/x /home/ana_b',
    );
  });

  it.each([
    ['as it is', 'C:\\Users\\Ana B\\work', '~\\work'],
    ['as JSON writes it', JSON.stringify({ p: 'C:\\Users\\Ana B\\work' }), '{"p":"~\\\\work"}'],
    [
      'as JSON in JSON',
      JSON.stringify(JSON.stringify('C:\\Users\\Ana B\\x')),
      '"\\"~\\\\\\\\x\\""',
    ],
    ['with slashes', 'c:/users/ana b/work', '~/work'],
    ['as an address', 'file:///C:/Users/Ana%20B/work', 'file:///~/work'],
    ['in capitals', 'C:\\USERS\\ANA B\\WORK', '~\\WORK'],
  ])('L29 AC 15: a home folder of Windows %s', (_form, text, masked) => {
    expect(homeMask(['C:\\Users\\Ana B'])(text)).toBe(masked);
  });

  const temp = 'AppData\\Local\\Temp\\koda-01\\x';
  it.each([
    ['the short name of %TEMP%', `C:\\Users\\ANASOU~1\\${temp}`, `~\\${temp}`],
    ['the short name when four are taken', `C:\\Users\\AN1F3C~1\\${temp}`, `~\\${temp}`],
    ['the short name with slashes', 'c:/users/anasou~2/x', '~/x'],
    ['Git Bash', '/c/Users/Ana Souza/project', '~/project'],
    ['Git Bash with a space for a shell', 'cd /c/Users/Ana\\ Souza/project', 'cd ~/project'],
    ['Git Bash with the short name', '/c/Users/ANASOU~1/x', '~/x'],
    ['WSL', '/mnt/c/Users/Ana Souza/project', '~/project'],
    ['Cygwin', '/cygdrive/c/Users/Ana Souza/x', '~/x'],
    ['an address of WSL', 'file:///mnt/c/Users/Ana%20Souza/x', 'file://~/x'],
  ])('L29 AC 15, §5.9.1: a home folder of Windows as %s', (_form, text, masked) => {
    const mask = homeMask(['C:\\Users\\Ana Souza']);
    expect(mask(text)).toBe(masked);
    expect(JSON.parse(mask(JSON.stringify({ text })))).toEqual({ text: masked });
    expect(JSON.parse(JSON.parse(mask(JSON.stringify(JSON.stringify(text)))))).toBe(masked);
  });

  it('L29 AC 15: the short name of other names, and the folder of somebody else stays', () => {
    const short = (name: string) => homeMask([`C:\\Users\\${name}`]);
    expect(short('ana.souza')('C:\\Users\\ANA~1.SOU\\x')).toBe('~\\x');
    expect(short('J. da Silva')('C:\\Users\\J~1.DAS\\x')).toBe('~\\x');
    expect(short('João Conceição')('C:\\Users\\JO_OCO~1\\x')).toBe('~\\x');
    expect(short('João Conceição')('C:\\Users\\JOÃOCO~1\\x')).toBe('~\\x');
    const mask = short('Ana Souza');
    for (const other of [
      'C:\\Users\\Bob\\x',
      'C:\\Users\\BOBSMI~1\\x',
      '/c/Users/Bob/x',
      '/mnt/d/Users/Ana Souza/x',
      'C:\\Users\\Ana Souza2\\x',
      'C:\\Users\\Public\\x',
    ])
      expect(mask(other)).toBe(other);
    // A name of eight letters has no short one.
    expect(short('ana')('C:\\Users\\ANA~1\\x')).toBe('C:\\Users\\ANA~1\\x');
  });

  it('L29 AC 15: the name that the temporary folder has for the home folder counts too', () => {
    const real = (path: string) => path.replace('/short', '/home/ana souza');
    expect(spelledHome('/home/ana souza', '/short/tmp/x', real)).toBe('/short');
    expect(spelledHome('/home/ana souza', '/tmp', real)).toBeUndefined();
  });

  it('L29 AC 15: a name with letters that JSON or an address writes in another way', () => {
    const mask = homeMask(['/home/joão "j" (x)+']);
    const path = '/home/joão "j" (x)+/w';
    expect(mask(path)).toBe('~/w');
    expect(mask(JSON.stringify({ path }))).toBe('{"path":"~/w"}');
    expect(mask(encodeURI(path))).toBe('~/w');
  });

  it('L29 AC 15: a home folder at the root masks nothing', () => {
    expect(homeMask(['/', ''])('/etc/hosts')).toBe('/etc/hosts');
  });
});
