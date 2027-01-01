import { access, constants } from 'node:fs/promises';
import { KodaError } from '../../kernel';

const DEVICE = '/dev/uinput';

/**
 * Says why `uinput` cannot work before a driver starts (L23 §5.4). Koda changes neither the
 * permission nor the group, so the person has to.
 */
export async function checkUinput(path = DEVICE): Promise<void> {
  try {
    await access(path, constants.W_OK);
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    const reason = missing ? 'uinput_missing' : 'uinput_no_access';
    throw new KodaError('computer.unsupported', { params: { reason } });
  }
}
