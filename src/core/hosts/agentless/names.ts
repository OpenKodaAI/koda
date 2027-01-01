import { posix } from 'node:path';

/** Where the things around one command are, in the folder of this desktop on a host (L24b §2.6). */

/** The folder for the doors, beside the one of the running commands. */
export const DOORS = 'd';

/** The private folders of the programs with pipes, in the folder of this desktop. */
export const PROGRAMS = 'run/rts';

export const boxOf = (run: string, id: string) => `${run}/${id}.box`;

/** The name of a socket has to be short, so a part of the id is all of it. */
export const doorOf = (run: string, id: string) =>
  posix.join(posix.dirname(run), DOORS, id.slice(-10));
