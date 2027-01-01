import type { Page } from '@playwright/test';

/** What the page counts about itself. It is there before the first script of the app. */
export interface Probe {
  timers: number;
  frames: number;
  /** Who set a timer or asked for a frame while `trace` is on: the call, its delay and its stack. */
  who: string[];
  trace: boolean;
  /** Requests to the Core by the words in their path, such as `messages/list`. */
  calls: string[];
  /** The paths of the requests that have their answer. */
  answers: string[];
  longTasks: number[];
  /** The time between two frames while `follow` is on. */
  gaps: number[];
  follow(on: boolean): void;
  /** Background of the page at each frame until the window is interactive. */
  grounds: string[];
  /** Milliseconds from `act` to the frame after `done` holds. */
  until(act: () => void, done: () => boolean, limitMs?: number): Promise<number>;
  /** Sent time in a text of the model to the frame that shows it. */
  latencies: number[];
}

declare global {
  // `var` is the only declaration that adds to `globalThis`.
  var kodaProbe: Probe;
}

/** Runs in the page, so it uses nothing from outside. */
function install(): void {
  if (location.protocol !== 'app:') return;
  const frame = window.requestAnimationFrame.bind(window);
  const probe: Probe = {
    timers: 0,
    frames: 0,
    who: [],
    trace: false,
    calls: [],
    answers: [],
    longTasks: [],
    gaps: [],
    grounds: [],
    latencies: [],
    follow(on) {
      following = on;
      let last = performance.now();
      const step = (now: number) => {
        if (!following) return;
        probe.gaps.push(now - last);
        last = now;
        frame(step);
      };
      if (on) frame((now) => ((last = now), frame(step)));
    },
    until(act, done, limitMs = 30_000) {
      return new Promise((resolve, reject) => {
        const from = performance.now();
        act();
        const look = () => {
          if (done()) {
            // The check runs before the frame is drawn. A task after it sees the drawn frame.
            const { port1, port2 } = new MessageChannel();
            port1.onmessage = () => {
              port1.close();
              resolve(performance.now() - from);
            };
            post.call(port2, 0);
          } else if (performance.now() - from > limitMs) reject(new Error('it did not happen'));
          else frame(look);
        };
        look();
      });
    },
  };
  let following = false;
  window.kodaProbe = probe;

  const post = MessagePort.prototype.postMessage;
  const words = (value: unknown): void => {
    const text = typeof value === 'string' ? value : value instanceof Blob ? '' : safe(value);
    const path = /"(?:u|url|path)":"?(?:orpc:\/\/[^/"]*)?\/?([\w/.]+)/.exec(text)?.[1];
    if (!path) return;
    probe.calls.push(path);
    const id = /"i":"?([\w-]+)/.exec(text)?.[1];
    if (id) waiting.set(id, path);
  };
  const waiting = new Map<string, string>();
  const heard = new WeakSet<MessagePort>();
  const hear = ({ data }: MessageEvent): void => {
    if (typeof data !== 'string') return;
    const id = /"i":"?([\w-]+)/.exec(data)?.[1] ?? '';
    const path = waiting.get(id);
    if (path) probe.answers.push(path);
    waiting.delete(id);
  };
  const safe = (value: unknown) => {
    try {
      return JSON.stringify(value) ?? '';
    } catch {
      return '';
    }
  };
  MessagePort.prototype.postMessage = function (this: MessagePort, ...args: never[]) {
    words(args[0]);
    if (!heard.has(this)) {
      heard.add(this);
      this.addEventListener('message', hear);
    }
    return (post as (...all: never[]) => void).apply(this, args);
  };

  const named = (call: string): void => {
    if (!probe.trace) return;
    // Without the line of the error, this function and the counter that called it.
    const stack = (new Error().stack ?? '').split('\n').slice(3, 11);
    probe.who.push([call, ...stack.map((line) => line.trim())].join('\n    '));
  };
  window.requestAnimationFrame = (run) => {
    probe.frames += 1;
    named(`requestAnimationFrame ${run.name}`);
    return frame(run);
  };
  for (const name of ['setTimeout', 'setInterval'] as const) {
    const real = window[name].bind(window) as (...args: unknown[]) => never;
    window[name] = ((run: unknown, ...rest: unknown[]) => {
      probe.timers += 1;
      named(`${name} ${typeof run === 'function' ? run.name : ''} ${String(rest[0] ?? 0)} ms`);
      // Each tick of an interval is a timer of its own.
      const counted = (...given: unknown[]) => {
        probe.timers += 1;
        named(`tick of setInterval ${String(rest[0] ?? 0)} ms`);
        if (typeof run === 'function') (run as (...all: unknown[]) => void)(...given);
      };
      return real(name === 'setInterval' ? counted : run, ...rest);
    }) as never;
  }
  new PerformanceObserver((list) =>
    probe.longTasks.push(...list.getEntries().map((entry) => entry.duration)),
  ).observe({ type: 'longtask', buffered: true });

  const ground = () => {
    if (document.body)
      probe.grounds.push(getComputedStyle(document.documentElement).colorScheme || 'none');
    if (performance.getEntriesByName('interactive').length === 0) frame(ground);
  };
  frame(ground);

  const seen = new Set<string>();
  const fresh = () => {
    const text = document.querySelector('main')?.textContent ?? '';
    const times = [...text.matchAll(/~(\d{13}\.\d)~/g)].map(([, at]) => String(at));
    const added = times.filter((at) => !seen.has(at));
    for (const at of added) seen.add(at);
    return added;
  };
  addEventListener('koda-perf-tokens', () => {
    // What is on the screen already came before this, and nobody saw when.
    fresh();
    new MutationObserver(() => {
      for (const at of fresh()) frame(() => probe.latencies.push(Date.now() - Number(at)));
    }).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  });
}

export const PROBE = `(${install.toString()})()`;

export const go = (page: Page, hash: string) =>
  page.evaluate((to) => void (location.hash = to), hash);

/** Waits for a mark of the app (`interactive`, `route:/inbox`) and returns its time. */
export async function markOf(page: Page, name: string, after = 0): Promise<number> {
  const found = await page.waitForFunction(
    ([wanted, from]) =>
      performance.getEntriesByName(wanted).findLast((entry) => entry.startTime > from)?.startTime,
    [name, after] as const,
    { timeout: 60_000, polling: 50 },
  );
  return Number(await found.jsonValue());
}
