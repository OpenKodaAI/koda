import { MessageChannelMain, type BrowserWindow } from 'electron';
import { ANSWER_FLUSH_CHANNEL, ANSWER_FLUSHED_CHANNEL } from '@koda/contracts/desktop-ipc';

/** Leave most of the 5 s OS shutdown deadline to the Core itself (L01 §5.5). */
export const ANSWER_TIMEOUT_MS = 1_500;

type Outcome = 'accepted' | 'refused' | 'timeout';

/** A new reply port per attempt binds the acknowledgement to the right window and
 * attempt. No answer, approval id or caller-provided channel crosses this interface. */
function request(window: BrowserWindow, loaded: boolean): Promise<Outcome> {
  if (window.isDestroyed() || window.webContents.isCrashed()) return Promise.resolve('accepted');
  // Chromium's initial empty document has no Koda preload to answer a shutdown request.
  const url = window.webContents.getURL();
  if (!loaded && (!url || url === 'about:blank')) return Promise.resolve('accepted');
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannelMain();
    const { webContents } = window;
    let vanished = false;
    const timer = setTimeout(() => finish(vanished ? 'refused' : 'timeout'), ANSWER_TIMEOUT_MS);
    const gone = () => finish('accepted');
    function finish(result: Outcome): void {
      clearTimeout(timer);
      webContents.off('render-process-gone', gone);
      port1.removeAllListeners();
      port1.close();
      resolve(result);
    }
    port1.once('message', ({ data }) => {
      finish(data === ANSWER_FLUSHED_CHANNEL ? 'accepted' : 'refused');
    });
    // The port of a page that crashes closes before Electron tells that its process is gone.
    port1.once('close', () => (vanished = true));
    webContents.once('render-process-gone', gone);
    port1.start();
    try {
      webContents.postMessage(ANSWER_FLUSH_CHANNEL, null, [port2]);
    } catch {
      port2.close();
      finish('timeout');
    }
  });
}

/** Only main application windows participate. A supervisor or update dialog has
 * no answer queue and must never block shutdown. */
export class AnswerBarrier {
  private readonly windows = new Set<BrowserWindow>();
  private readonly loaded = new WeakSet<BrowserWindow>();
  /** Their pages ended with every answer in them, and the new ones are not there yet. */
  private readonly ended = new WeakSet<BrowserWindow>();
  private readonly requests = new WeakMap<BrowserWindow, Promise<Outcome>>();
  private warning?: Promise<boolean>;
  /** The windows that the open warning is about, and what closes it once none of them is left. */
  private readonly silent = new Set<BrowserWindow>();
  private stopAsking?: AbortController;

  constructor(
    private readonly confirmLoss: (signal: AbortSignal) => Promise<boolean>,
    private readonly quitting: () => boolean,
  ) {}

  watch(window: BrowserWindow): void {
    this.windows.add(window);
    window.once('closed', () => this.windows.delete(window));
    let closing = false;
    let released = false;

    window.on('close', (event) => {
      if (this.quitting() || released) return;
      event.preventDefault();
      if (closing) return;
      closing = true;
      void this.flush(window).then(async (result) => {
        const force = result === 'timeout' && (await this.warn([window]));
        closing = false;
        if (window.isDestroyed()) return;
        if (force) return window.destroy();
        if (result !== 'accepted') return;
        released = true;
        window.close();
        released = false;
      });
    });

    // The renderer cancels a reload only while answers are pending. Retry the
    // navigation after the Core has acknowledged them, leaving refusals visible.
    let reloading = false;
    let forceReload = false;
    window.webContents.on('did-finish-load', () => {
      this.loaded.add(window);
      this.ended.delete(window);
      forceReload = false;
    });
    window.webContents.on('render-process-gone', () => {
      this.ended.add(window);
      // A system that keeps the memory of a broken page tells of its end late.
      if (this.silent.delete(window) && this.silent.size === 0) this.stopAsking?.abort();
    });
    window.webContents.on('will-prevent-unload', (event) => {
      if (this.quitting() || forceReload) {
        event.preventDefault();
        forceReload = false;
        return;
      }
      if (reloading || closing) return;
      reloading = true;
      void this.flush(window).then(async (result) => {
        forceReload = result === 'timeout' && (await this.warn([window]));
        reloading = false;
        if ((result === 'accepted' || forceReload) && !window.isDestroyed()) {
          window.webContents.reload();
        }
      });
    });
  }

  async flushAll(osShutdown: boolean): Promise<boolean> {
    const windows = [...this.windows];
    const results = await Promise.all(windows.map((window) => this.flush(window)));
    if (osShutdown) return true;
    if (results.includes('refused')) return false;
    const silent = windows.filter((_window, at) => results[at] === 'timeout');
    return silent.length === 0 || this.warn(silent);
  }

  private flush(window: BrowserWindow): Promise<Outcome> {
    if (this.ended.has(window)) return Promise.resolve('accepted');
    const current = this.requests.get(window);
    if (current) return current;
    const result = request(window, this.loaded.has(window)).finally(() =>
      this.requests.delete(window),
    );
    this.requests.set(window, result);
    return result;
  }

  /** True when the person leaves anyway, or when every page that was silent had ended. */
  private warn(windows: BrowserWindow[]): Promise<boolean> {
    for (const window of windows) if (!this.ended.has(window)) this.silent.add(window);
    if (this.silent.size === 0) return Promise.resolve(true);
    if (this.warning) return this.warning;
    const asking = new AbortController();
    this.stopAsking = asking;
    this.warning = this.confirmLoss(asking.signal)
      .then((leave) => leave || asking.signal.aborted)
      .catch(() => asking.signal.aborted)
      .finally(() => {
        this.warning = undefined;
        this.stopAsking = undefined;
        this.silent.clear();
      });
    return this.warning;
  }
}
