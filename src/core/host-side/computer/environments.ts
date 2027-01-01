import { readdirSync, readFileSync, statSync } from 'node:fs';
import type { Environment } from './display';

/** As long as an environment of Linux can be. */
const MAX_BYTES = 2 * 1024 * 1024;
const NAMES = new Set([
  ...['DISPLAY', 'XAUTHORITY', 'WAYLAND_DISPLAY', 'XDG_SESSION_TYPE', 'SUDO_UID'],
]);

function parse(text: string): Environment {
  const env: Record<string, string> = {};
  for (const entry of text.split('\0')) {
    const at = entry.indexOf('=');
    if (at > 0 && NAMES.has(entry.slice(0, at))) env[entry.slice(0, at)] = entry.slice(at + 1);
  }
  return env;
}

/** What the programs of this user on this Linux were started with. Only the names of a screen. */
export function* environmentsOfUser(uid: number, root = '/proc'): Generator<Environment> {
  let names: string[];
  try {
    names = readdirSync(root).filter((name) => /^\d+$/.test(name));
  } catch {
    return;
  }
  for (const name of names) {
    const file = `${root}/${name}/environ`;
    try {
      if (statSync(`${root}/${name}`).uid !== uid) continue;
      const bytes = readFileSync(file);
      if (bytes.length > 0 && bytes.length <= MAX_BYTES) yield parse(bytes.toString());
    } catch {
      // It ended, or it is not ours to read.
    }
  }
}
