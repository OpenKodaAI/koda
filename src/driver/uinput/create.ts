import { spawn } from 'node:child_process';
import { access, constants, open, type FileHandle } from 'node:fs/promises';
import { DriverRefusal } from '../device';
import { BUTTON_CODES } from '../buttons';
import { DEVICE_KEYS } from './keys';
import { deviceBytes, setupCalls } from './wire';

export const UINPUT = '/dev/uinput';
const HELPER_MS = 5_000;

/**
 * Node has no `ioctl`, and the device needs some of them before its first event. One of these
 * programs, which a Linux desktop has, makes the calls on the file that this process opened, and
 * ends. It writes no event. The device belongs to the open file, so it goes with this process.
 */
const HELPERS: readonly { program: string; args: readonly string[] }[] = [
  {
    program: '/usr/bin/python3',
    args: [
      '-I',
      '-S',
      '-c',
      'import fcntl,sys\nfor c in sys.argv[1:]:\n r,v=map(int,c.split(":"))\n fcntl.ioctl(3,r,v)',
    ],
  },
  {
    program: '/usr/bin/perl',
    args: [
      '-e',
      'open(my $f,"+<&=",3) or exit 1; for (@ARGV) { my ($r,$v)=split /:/; defined(ioctl($f,$r+0,$v+0)) or exit 1 }',
    ],
  },
];

export interface UinputSystem {
  path?: string;
  helpers?: typeof HELPERS;
}

async function helperOf(helpers: typeof HELPERS) {
  for (const helper of helpers) {
    try {
      await access(helper.program, constants.X_OK);
      return helper;
    } catch {
      // The next one.
    }
  }
  return undefined;
}

function run(file: FileHandle, { program, args }: (typeof HELPERS)[number]): Promise<boolean> {
  const keys = [...DEVICE_KEYS, ...Object.values(BUTTON_CODES)];
  const calls = setupCalls(keys).map((call) => call.join(':'));
  return new Promise((resolve) => {
    const child = spawn(program, [...args, ...calls], {
      stdio: ['ignore', 'ignore', 'ignore', file.fd],
      env: {},
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), HELPER_MS);
    const done = (ok: boolean) => {
      clearTimeout(timer);
      resolve(ok);
    };
    child.once('error', () => done(false));
    child.once('exit', (code) => done(code === 0));
  });
}

/**
 * The file of a new input device. Koda changes no permission and no group: without access it
 * refuses with `computer.unsupported`.
 */
export async function createUinput(system: UinputSystem = {}): Promise<FileHandle> {
  const helper = await helperOf(system.helpers ?? HELPERS);
  if (!helper) throw new DriverRefusal('computer.unsupported');
  const file = await open(system.path ?? UINPUT, constants.O_WRONLY | constants.O_NONBLOCK).catch(
    () => {
      throw new DriverRefusal('computer.unsupported');
    },
  );
  try {
    await file.write(deviceBytes());
    if (!(await run(file, helper))) throw new DriverRefusal('computer.driver_failed');
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}
