import type { NativeContext } from '../../integrations';
import {
  authorizeInvocation,
  ownership,
  type AccessDeps,
  type Invocation,
} from './m6-native-access-authority';
import { environment } from './m6-native-access-form';
import { fileWriter } from './m6-native-access-files';
import { gitBranch } from './m6-native-access-git';
import type { Kernel } from './types';

const files = new Map([
  ['dropbox', 'read_file'],
  ['google-drive', 'read_file'],
  ['microsoft', 'read_file'],
  ['gmail', 'read_message'],
]);

export function buildNativeAccess(k: Kernel, d: AccessDeps) {
  const owners = ownership(k);
  return (i: Invocation) => {
    const { integrationId: id, tool } = i;
    const file = files.get(id) === tool;
    const push = id === 'gitlab' && tool === 'push_branch';
    const form = id === 'vercel' && tool === 'set_env';
    if (!file && !push && !form) return (context: NativeContext) => context;
    const access = authorizeInvocation(k, d, i, owners);
    const bindings = file
      ? { storeBlob: fileWriter(d, i, access) }
      : push
        ? gitBranch(d, i, access)
        : { environmentValue: environment(k, d, i, access) };
    return (context: NativeContext): NativeContext => ({ ...access.attach(context), ...bindings });
  };
}
