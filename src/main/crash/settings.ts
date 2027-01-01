import type { Workspace } from '../follow-settings';
import type { CrashSetting } from './index';

/** What the person chose about the crash reports. Undefined: the Core has not said it. */
export function crashSetting(workspace: Workspace): CrashSetting | undefined {
  const enabled: unknown = workspace['diagnostics.crashUpload.enabled'];
  const endpoint: unknown = workspace['diagnostics.crashUpload.endpoint'];
  if (typeof enabled !== 'boolean') return undefined;
  return { enabled, endpoint: typeof endpoint === 'string' ? endpoint : '' };
}
