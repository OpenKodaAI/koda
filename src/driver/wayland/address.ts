import { Buffer } from 'node:buffer';

/** Where the session bus listens. */
export type Env = Readonly<Record<string, string | undefined>>;

const SAFE = /^[\w/.\\*-]$/;

/** `%2F` and the like. Null for a value that no bus writes. */
function unescape(value: string): string | null {
  const bytes: number[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const character = value[i] ?? '';
    if (character === '%') {
      const hex = value.slice(i + 1, i + 3);
      if (!/^[0-9a-f]{2}$/i.test(hex)) return null;
      bytes.push(Number.parseInt(hex, 16));
      i += 2;
    } else if (SAFE.test(character)) bytes.push(character.charCodeAt(0));
    else return null;
  }
  const text = Buffer.from(bytes).toString();
  return text === '' || text.includes('\0') ? null : text;
}

/**
 * The paths of the sockets to try, in order. Only a Unix socket of this computer: `unixexec` starts
 * a program and `tcp` leaves the computer. A socket in the abstract space begins with a zero byte.
 */
export function busPaths(env: Env): string[] {
  const runtime = env['XDG_RUNTIME_DIR'];
  const address =
    env['DBUS_SESSION_BUS_ADDRESS'] ||
    (runtime?.startsWith('/') ? `unix:path=${[...runtime].map(escaped).join('')}/bus` : '');
  return address.split(';').flatMap((one) => {
    if (!one.startsWith('unix:')) return [];
    const values = new Map(
      one
        .slice('unix:'.length)
        .split(',')
        .map((pair) => {
          const at = pair.indexOf('=');
          return [pair.slice(0, at), unescape(pair.slice(at + 1))] as const;
        }),
    );
    const [path, abstract] = [values.get('path'), values.get('abstract')];
    if (path?.startsWith('/')) return [path];
    return abstract ? [`\0${abstract}`] : [];
  });
}

const escaped = (character: string) =>
  SAFE.test(character)
    ? character
    : [...Buffer.from(character)].map((b) => `%${b.toString(16).padStart(2, '0')}`).join('');
