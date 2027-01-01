import { dirname } from 'node:path';
import { windowsForms } from './windows-home';

/** Puts `~` in the place of the home folder, in each form that a line of a log can have it. */
export function homeMask(folders: readonly string[]): (text: string) => string {
  const forms = new Set<string>();
  const patterns = new Set<string>();
  for (const folder of folders) {
    const home = folder.replace(/[\\/]+$/, '');
    // `/` is the home of some services. In its place there would be nothing left to read.
    if (home.length < 3) continue;
    const windows = windowsForms(home);
    if (windows) patterns.add(windows);
    const slashes = home.replaceAll('\\', '/');
    const address = slashes
      .split('/')
      .map(encodeURIComponent)
      .join('/')
      .replace(/^\w%3A/i, (drive) => {
        return `${drive.slice(0, 1)}:`;
      });
    for (const form of [home, slashes, address, encodeURI(slashes)]) {
      forms.add(form);
      // As JSON writes it, and as JSON inside of JSON does.
      forms.add(form.replaceAll('\\', '\\\\'));
      forms.add(form.replaceAll('\\', '\\\\\\\\'));
    }
    const json = JSON.stringify(home).slice(1, -1);
    forms.add(json);
    forms.add(JSON.stringify(json).slice(1, -1));
  }
  if (forms.size === 0) return (text) => text;
  const any = [...forms]
    .sort((a, b) => b.length - a.length)
    .map((form) => form.replace(/[$()*+.?[\\\]^{|}]/g, '\\$&'))
    .concat(...patterns)
    .join('|');
  // `/home/ana` is not the start of `/home/anabel`, nor `ANA` of `ANA~1`. Windows and macOS read no difference of case.
  const found = new RegExp(`(?:${any})(?![\\p{L}\\p{N}_~-])`, 'giu');
  return (text) => text.replace(found, '~');
}

/**
 * The home folder as `inside` spells it, a folder in it: `%TEMP%` has the short name that Windows
 * gave the folder, also when that one cannot be told from the name.
 */
export function spelledHome(
  home: string,
  inside: string,
  real: (path: string) => string,
): string | undefined {
  for (let dir = inside; dirname(dir) !== dir; dir = dirname(dir))
    if (real(dir) === real(home)) return dir;
  return undefined;
}
