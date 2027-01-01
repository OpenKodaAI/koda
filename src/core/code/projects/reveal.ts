import { KodaError } from '../../kernel';
import type { ProjectsDeps } from './ports';

import { restrictedName } from './porcelain';
export function executableHeader(bytes: Uint8Array) {
  return /^(2321|4d5a|7f454c46|feedfa(c[ef])|c[ef]faedfe|cafebabe)/.test(
    Buffer.from(bytes.subarray(0, 4)).toString('hex'),
  );
}
export async function revealOnly(d: ProjectsDeps, file: string, path: string) {
  const st = await d.workspace.lstat(file);
  if (!st) throw new KodaError('code.path_denied');
  if (st.kind !== 'file' || (st.mode & 0o111) !== 0 || restrictedName(path)) return true;
  return executableHeader(await d.workspace.readFile(file, { offset: 0, length: 256 }));
}
