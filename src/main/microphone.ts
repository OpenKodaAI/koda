import type { MicrophoneState } from '@koda/contracts/entities/voice';

export type { MicrophoneState };

/** What main needs of the system (Electron in `electron-host.ts`). */
export interface MicrophoneSystem {
  platform: string;
  /** `getMediaAccessStatus('microphone')`. */
  status(): string;
  /** `askForMediaAccess('microphone')`, which only macOS has. */
  ask(): Promise<unknown>;
  openSettings(url: string): Promise<void>;
}

/** The microphone of this computer, for dictation and for the page of the permissions. */
export interface MicrophoneAccess {
  state(): MicrophoneState;
  /** The question of the system. It comes once, so it is asked only while nobody answered it. */
  ask(): Promise<MicrophoneState>;
  /** The page of the system with the switch. */
  openSettings(): Promise<boolean>;
}

const STATES = new Set<string>(['granted', 'denied', 'not-determined', 'restricted']);
/** macOS 13 and later, and every Windows that Koda runs on. */
const PAGES: Readonly<Partial<Record<string, string>>> = {
  darwin:
    'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Microphone',
  win32: 'ms-settings:privacy-microphone',
};

/**
 * Electron refuses a recording after macOS said no, but asks nothing while nobody answered: the
 * recording starts, and holds silence until then (`web_contents_permission_helper.cc`, L14 §5.5).
 * So main asks before the page opens the microphone.
 */
export function createMicrophone(system: MicrophoneSystem): MicrophoneAccess {
  const page = PAGES[system.platform];

  function state(): MicrophoneState {
    if (page === undefined) return 'unsupported';
    const value = system.status();
    // An answer nobody knows is not a permission.
    return STATES.has(value) ? (value as MicrophoneState) : 'unknown';
  }

  return {
    state,
    async ask() {
      if (system.platform === 'darwin' && state() === 'not-determined')
        // A question that failed leaves the state as it was.
        await system.ask().catch(() => undefined);
      return state();
    },
    openSettings() {
      if (page === undefined) return Promise.resolve(false);
      return system.openSettings(page).then(
        () => true,
        () => false,
      );
    },
  };
}
