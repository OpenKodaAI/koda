import { join } from 'node:path';
import { autostartEntry, isAutostartOff, launchAgent, withExecutable } from './entries';

export { HIDDEN_FLAG } from './entries';

export interface LoginItemSystem {
  platform: NodeJS.Platform;
  /** Of the build. Undefined: a build of a developer, which registers nothing. */
  track: 'signed' | 'unsigned' | undefined;
  /** What starts Koda: the AppImage itself, not the folder where it is mounted. */
  executable: string;
  home: string;
  /** `XDG_CONFIG_HOME`. */
  config: string;
  files: {
    /** Undefined: there is none. */
    read(path: string): string | undefined;
    write(path: string, text: string): void;
    remove(path: string): void;
  };
  /** What the system keeps itself: the app service of macOS, the `Run` key of Windows. */
  service: { set(on: boolean): void; on(): boolean };
}

export interface LoginItem {
  set(on: boolean): { ok: boolean; method: string };
  /** `null`: nobody can tell. */
  on(): boolean | null;
  /** Every entry of Koda, of the other track too. */
  remove(): { ok: boolean; method: string };
  /** At a start: an entry follows the app to its new place, and to the track of this build. */
  settle(): void;
}

const NONE: LoginItem = {
  set: () => ({ ok: false, method: 'unsupported' }),
  on: () => null,
  remove: () => ({ ok: true, method: 'none' }),
  settle: () => undefined,
};

/** The login item for each platform and track (L26 §5.7). */
export function createLoginItem(system: LoginItemSystem): LoginItem {
  const { platform, track, executable, files, service } = system;
  if (!track) return NONE;

  const attempt = (method: string, work: () => boolean) => {
    try {
      return { ok: work(), method };
    } catch {
      return { ok: false, method };
    }
  };

  /** One file is the whole entry. */
  function ofFile(
    method: string,
    path: string,
    entry: { text(): string; off(text: string): boolean; moved(text: string): string },
  ): LoginItem {
    const isOn = () => {
      const text = files.read(path);
      return text !== undefined && !entry.off(text);
    };
    const set = (on: boolean) =>
      attempt(method, () => {
        if (on) files.write(path, entry.text());
        else files.remove(path);
        return isOn() === on;
      });
    return {
      set,
      on: () => {
        try {
          return isOn();
        } catch {
          return null;
        }
      },
      remove: () => set(false),
      settle() {
        const text = files.read(path);
        if (text === undefined || entry.off(text)) return;
        const moved = entry.moved(text);
        if (moved !== text) files.write(path, moved);
      },
    };
  }

  const ofSystem: LoginItem = {
    // The person can have forbidden it in the settings of the system: then it stays off.
    set: (on) =>
      attempt('login-item', () => {
        service.set(on);
        return service.on() === on;
      }),
    on: () => service.on(),
    remove: () => ofSystem.set(false),
    settle: () => undefined,
  };

  if (platform === 'win32') return ofSystem;
  if (platform === 'linux')
    return ofFile('autostart', join(system.config, 'autostart', 'dev.koda.app.desktop'), {
      text: () => autostartEntry(executable),
      off: isAutostartOff,
      moved: (text) => withExecutable(text, executable),
    });
  if (platform !== 'darwin') return NONE;

  const agentPath = join(system.home, 'Library', 'LaunchAgents', 'dev.koda.app.plist');
  const agent = ofFile('launch-agent', agentPath, {
    text: () => launchAgent(executable),
    off: () => false,
    moved: () => launchAgent(executable),
  });
  if (track === 'unsigned') return agent;
  return {
    ...ofSystem,
    remove() {
      const [service, file] = [ofSystem.remove(), agent.remove()];
      return { ok: service.ok && file.ok, method: 'login-item' };
    },
    settle() {
      if (!agent.on()) return;
      // The unsigned build before this one started at login. First the new entry, then the old one.
      if (ofSystem.set(true).ok) agent.remove();
    },
  };
}
