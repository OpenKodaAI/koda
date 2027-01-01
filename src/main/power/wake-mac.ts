import type { WakeEntries, WakeSystem } from './wake';

const PMSET = '/usr/bin/pmset';
/** Every entry names its owner. Only these are ever removed. */
export const OWNER = 'dev.koda.wake';
const LISTED = /\bwake at (\d{2}\/\d{2}\/\d{2,4} \d{2}:\d{2}:\d{2}) by '?([^'\s]+)'?\s*$/;

/** `pmset` reads and writes local time as `MM/dd/yyyy HH:mm:ss`. */
export function pmsetTime(at: Date): string {
  const two = (value: number) => String(value).padStart(2, '0');
  const day = [two(at.getMonth() + 1), two(at.getDate()), String(at.getFullYear())].join('/');
  return `${day} ${[at.getHours(), at.getMinutes(), at.getSeconds()].map(two).join(':')}`;
}

/** The list may show two digits of the year. */
const fullYear = (time: string) => time.replace(/^(\d{2}\/\d{2}\/)(\d{2}) /, '$120$2 ');

/**
 * `pmset` lists entries for everyone and changes them for an administrator only. Main asks for no
 * password: the call comes when the computer goes to sleep, with nobody there to answer (R4270).
 */
export function macWakes({ run }: Pick<WakeSystem, 'run'>): WakeEntries {
  const change = async (args: readonly string[]) => (await run(PMSET, args)).code === 0;
  return {
    method: 'pmset',
    name: pmsetTime,
    async mine() {
      const { stdout } = await run(PMSET, ['-g', 'sched']);
      return stdout.split('\n').flatMap((line) => {
        const [, time, owner] = LISTED.exec(line) ?? [];
        return time !== undefined && owner === OWNER ? [fullYear(time)] : [];
      });
    },
    add: (at) => change(['schedule', 'wake', pmsetTime(at), OWNER]),
    remove: (time) => change(['schedule', 'cancel', 'wake', time, OWNER]),
  };
}
