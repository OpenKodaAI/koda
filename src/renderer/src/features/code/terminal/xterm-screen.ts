import { FitAddon } from '@xterm/addon-fit';
import { Terminal, type ITheme } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import type { FrameHandler } from '@/services';
import type { TerminalSize } from '@/services/code';
import { terminalInput, terminalReader, type ScreenState } from './terminal-io';

export interface ScreenConfig {
  scrollback: number;
  writable: boolean;
  resizable: boolean;
  active: boolean;
}
interface Handlers {
  attach: (frame: FrameHandler) => () => void;
  status: (state: ScreenState, code?: number | null) => void;
  write: (data: string) => Promise<boolean>;
  resize: (size: TerminalSize) => Promise<boolean>;
  fail: (reason: 'tooLarge' | 'failed' | 'resize') => void;
  link: (url: string) => void;
}

function palette(host: HTMLElement): ITheme {
  const style = getComputedStyle(host);
  const token = (name: string) => style.getPropertyValue(name).trim() || undefined;
  return {
    background: token('--bg-inset'),
    foreground: token('--fg'),
    cursor: token('--fg'),
    cursorAccent: token('--bg-inset'),
    red: token('--danger'),
    green: token('--success'),
    blue: token('--info'),
    yellow: token('--warning'),
    magenta: token('--ai'),
  };
}

/** One outstanding resize per PTY. While fitting, only the latest dimensions matter. */
function fitScreen(
  host: HTMLElement,
  fit: FitAddon,
  screen: Terminal,
  handlers: Handlers,
  resizable: boolean,
) {
  let closed = false;
  let busy = false;
  let requested: TerminalSize | undefined;
  let next: TerminalSize | undefined;
  async function flush() {
    if (busy) return;
    busy = true;
    try {
      while (next && !closed && resizable) {
        const size = next;
        next = undefined;
        if (!(await handlers.resize(size)) && !closed && resizable) handlers.fail('resize');
      }
    } finally {
      busy = false;
    }
  }
  function measure() {
    if (closed) return;
    const measured = fit.proposeDimensions();
    if (!measured || !Number.isFinite(measured.cols) || !Number.isFinite(measured.rows)) return;
    const cols = Math.min(1000, Math.max(2, measured.cols));
    const rows = Math.min(500, Math.max(1, measured.rows));
    if (screen.cols !== cols || screen.rows !== rows) screen.resize(cols, rows);
    if (!resizable || (requested?.cols === cols && requested.rows === rows)) return;
    next = { cols, rows };
    requested = next;
    void flush();
  }
  const observer = new ResizeObserver(measure);
  observer.observe(host);
  measure();
  return {
    dispose: () => {
      closed = true;
      observer.disconnect();
    },
    enable: (value: boolean) => {
      if (resizable === value) return;
      resizable = value;
      if (value) measure();
    },
  };
}

export function openScreen(
  host: HTMLElement,
  initial: TerminalSize,
  config: ScreenConfig,
  handlers: Handlers,
) {
  const fit = new FitAddon();
  const style = getComputedStyle(host);
  const screen = new Terminal({
    ...initial,
    scrollback: config.scrollback,
    theme: palette(host),
    fontFamily: style.fontFamily,
    fontSize: parseFloat(style.fontSize) || 12,
    cursorBlink: !matchMedia('(prefers-reduced-motion: reduce)').matches,
    screenReaderMode: true,
    disableStdin: true,
    linkHandler: { activate: (_event, url) => handlers.link(url) },
  });
  screen.loadAddon(fit);
  screen.open(host);
  const theme = new MutationObserver(() => {
    screen.options.theme = palette(host);
  });
  theme.observe(host.closest('[data-theme]') ?? document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });
  const size = fitScreen(host, fit, screen, handlers, config.resizable);
  let input: ReturnType<typeof terminalInput> | undefined;
  let active = false;
  function update(current: ScreenConfig) {
    if (!current.writable) {
      input?.dispose();
      input = undefined;
    } else input ??= terminalInput(handlers.write, handlers.fail);
    size.enable(current.resizable);
    screen.options.disableStdin = !current.writable;
    if (screen.options.scrollback !== current.scrollback)
      screen.options.scrollback = current.scrollback;
    if (current.active && !active) screen.focus();
    active = current.active;
  }
  update(config);
  const writer = screen.onData((data) => input?.accept(data));
  const reader = terminalReader(screen, handlers.status);
  const detach = handlers.attach(reader.frame);

  return {
    update,
    clear: () => screen.clear(),
    dispose: () => {
      input?.dispose();
      input = undefined;
      size.dispose();
      theme.disconnect();
      writer.dispose();
      reader.dispose();
      detach();
      screen.dispose();
    },
  };
}
export type ScreenHandle = ReturnType<typeof openScreen>;
