import type { DevicePlatform } from '@koda/contracts/views/remote';

/** What the computer shows for this phone until somebody gives it another name (L24 §5.4). */
export function describeDevice(
  agent: string,
  touchPoints = 0,
): { name: string; platform: DevicePlatform } {
  if (/iPhone/.test(agent)) return { name: 'iPhone', platform: 'ios' };
  // An iPad says that it is a Mac, and no Mac has a touch screen.
  if (/iPad/.test(agent) || (/Macintosh/.test(agent) && touchPoints > 1))
    return { name: 'iPad', platform: 'ios' };
  if (/Android/.test(agent)) {
    const [, model] = /Android [^;)]*; ([^;)]+?)(?: Build\/[^)]*)?\)/.exec(agent) ?? [];
    return { name: model && model !== 'K' ? model.slice(0, 40) : 'Android', platform: 'android' };
  }
  if (/Macintosh/.test(agent)) return { name: 'Mac', platform: 'macos' };
  if (/Windows/.test(agent)) return { name: 'Windows', platform: 'windows' };
  if (/Linux/.test(agent)) return { name: 'Linux', platform: 'linux' };
  return { name: 'Browser', platform: 'other' };
}
