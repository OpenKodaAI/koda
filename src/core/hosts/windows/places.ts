import { win32 } from 'node:path';
import { KodaError } from '../../kernel';

/**
 * Paths of a Windows host (L24b §5.30). A name that Windows takes for something else than the file
 * it says is refused before anything is asked of the host: a stream, a device, a name whose last
 * dot or space goes away. The helper refuses the same ones, and the file transfer would not.
 */

const DEVICE =
  /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9\u00b9\u00b2\u00b3])(?: *\..*)?$/i;
// eslint-disable-next-line no-control-regex -- a name with a control character is refused
const ODD = /[<>:"|?*\u0000-\u001f\u007f]|[. ]$/;
const MAX_PATH = 4_096;

const invalid = () => new KodaError('guardrail.invalid_path', { detail: 'windows path' });

/** Whether an absolute path is one of a Windows host. No path of another system begins so. */
export const isWindowsPath = (path: string): boolean => /^(?:[A-Za-z]:[\\/]|\\\\)/.test(path);

/** `C:\folder\name`. Only a drive counts: the file transfer reaches nothing else. */
export function placeOf(path: string): string {
  if (!/^[A-Za-z]:[\\/]/.test(path) || path.length > MAX_PATH) throw invalid();
  const plain = win32.normalize(path);
  const names = plain.slice(3).split('\\').filter(Boolean);
  if (names.some((name) => ODD.test(name) || DEVICE.test(name))) throw invalid();
  return plain.slice(0, 1).toUpperCase() + ':\\' + names.join('\\');
}

/** The same path in the words of the file transfer. */
export const transferPath = (path: string): string => '/' + placeOf(path).replaceAll('\\', '/');
