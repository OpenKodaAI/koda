import { connectSettingsProjection } from '@/features/settings';
import { connectSidebarFlags } from '@/features/sidebar';
import {
  KODA_TARGET,
  getDataLayer,
  importLegacySettings,
  runCommand,
  setCommandFeedback,
  type LegacyImportOutcome,
} from '@/services';
import { connectAnswerNotice } from './answer-notice';
import { toastFeedback } from './command-feedback';
import { startMarks, type MarkPorts } from './marks';
import { shownRoute } from './shown-route';

let started = false;

/**
 * Window start-up of the data layer (L30 §5.8): create the transport and boot, send command
 * failures to the toast store, project `settings.all` into the preference stores and the Core's
 * conversation flags into the sidebar, then run the
 * one-time `localStorage` migration without blocking the first paint (§5.8 step 4, §5.10).
 */
export function startDataLayer(): void {
  if (started) return;
  started = true;
  const layer = getDataLayer();
  setCommandFeedback(toastFeedback);
  connectAnswerNotice();
  connectSettingsProjection();
  connectSidebarFlags();
  void layer.connection.whenReady().then(() => migrateLegacyStorage());
}

/** L27 §3. Only the desktop window: `diagnostics.*` is for this computer. */
export function markScreens(router: MarkPorts['router']): void {
  if (KODA_TARGET !== 'desktop') return;
  const layer = getDataLayer();
  startMarks({
    router,
    shown: shownRoute,
    cache: layer.cache,
    page: document,
    now: () => performance.now(),
    nextFrame: (run) => void requestAnimationFrame(run),
    idle: (run) => void requestIdleCallback(run),
    mark(name) {
      const { startTime } = performance.mark(name);
      const atMs = performance.timeOrigin + startTime;
      // Past the command runner: a mark that is lost costs a line in a log and shows no toast.
      void layer.connection
        .whenReady()
        .then(() => layer.transport.client.diagnostics.mark({ name, atMs }))
        .catch(() => undefined);
    },
  });
}

/**
 * §5.10: the UI-phase settings keys go to `settings.importLegacy` once (local principal only; the
 * PWA has no legacy keys). The sidebar v1 key is migrated by the sidebar store's `persist`.
 */
export function migrateLegacyStorage(
  storage: Storage | undefined = safeLocalStorage(),
): Promise<LegacyImportOutcome> {
  if (KODA_TARGET === 'pwa' || !storage) return Promise.resolve('none');
  return importLegacySettings(storage, (input) => runCommand('settings.importLegacy', input));
}

function safeLocalStorage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}
