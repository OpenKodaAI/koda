import { runCommand, type KodaTarget } from '@/services';
import { platform, type Platform } from '@/shared/lib/platform';

/** Why nothing was recorded. Each has its own sentence and its own next step (L14 §5.5.2). */
export type MicrophoneProblem = 'refused' | 'managed' | 'none' | 'busy' | 'unknown';

/** Who gives the permission: the system of this computer, or a browser. */
export type PermissionPlace = Platform | 'browser';
export const permissionPlace = (target: KodaTarget): PermissionPlace =>
  target === 'desktop' ? platform : 'browser';

/**
 * macOS asks only when the app asks it, and a recording without an answer holds silence. So the
 * desktop asks before it opens the microphone. A browser asks by itself.
 */
export async function askForMicrophone(target: KodaTarget): Promise<MicrophoneProblem | undefined> {
  if (target !== 'desktop') return undefined;
  try {
    const { state } = await runCommand(
      'voice.allowMicrophone',
      { action: 'ask' },
      { failNotice: false },
    );
    if (state === 'denied') return 'refused';
    return state === 'restricted' ? 'managed' : undefined;
  } catch {
    // Without an answer the microphone itself says whether it opens.
    return undefined;
  }
}

const NAMES: Readonly<Record<string, MicrophoneProblem>> = {
  NotAllowedError: 'refused',
  SecurityError: 'refused',
  NotFoundError: 'none',
  OverconstrainedError: 'none',
  NotReadableError: 'busy',
  AbortError: 'busy',
};

/** What `getUserMedia` refused with. */
export const problemOf = (error: unknown): MicrophoneProblem =>
  (error instanceof DOMException && NAMES[error.name]) || 'unknown';
