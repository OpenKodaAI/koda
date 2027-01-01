import { describe, expect, it } from 'vitest';
import { routeName, startMarks, type MarkPorts } from './marks';

type State = MarkPorts['router']['state'];
const at = (pathname: string, ...paths: string[]): State => ({
  location: { pathname },
  matches: paths.map((path) => ({ route: { path } })),
});

function setup() {
  const frames: (() => void)[] = [];
  const marks: string[] = [];
  let listener: (state: State) => void = () => undefined;
  let loading = true;
  let skeleton = false;
  let now = 0;
  let shown = '/home';
  let slow = false;
  const stop = startMarks({
    router: {
      state: at('/home', '/home'),
      subscribe(next) {
        listener = next;
        return () => (listener = () => undefined);
      },
    },
    shown: () => shown,
    cache: {
      all: () => [{ subscribers: 1, status: loading ? 'loading' : 'ready' }] as never,
    },
    page: {
      querySelector: (selector: string) => (selector === 'main' || skeleton ? document.body : null),
    } as MarkPorts['page'],
    now: () => now,
    nextFrame: (run) => void frames.push(run),
    idle: (run) => run(),
    mark: (name) => void marks.push(name),
  });
  return {
    marks,
    frames,
    stop,
    go(state: State) {
      if (!slow) shown = state.location.pathname;
      listener(state);
    },
    /** The router keeps the old screen until `commit`. */
    renderSlowly: () => (slow = true),
    commit: (pathname: string) => (shown = pathname),
    loaded: () => (loading = false),
    placeholder: (on: boolean) => (skeleton = on),
    wait: (ms: number) => (now += ms),
    frame() {
      for (const run of frames.splice(0)) run();
    },
  };
}

describe('the marks of the renderer (L27 §3)', () => {
  it('marks a screen when its queries have answers, and the first one as interactive', () => {
    const t = setup();
    t.frame();
    t.frame();
    expect(t.marks).toEqual([]);
    t.loaded();
    t.frame();
    expect(t.marks).toEqual([]);
    t.frame();
    expect(t.marks).toEqual(['route:/home', 'interactive']);
    t.go(at('/inbox', '/inbox'));
    t.frame();
    t.frame();
    expect(t.marks.slice(2)).toEqual(['route:/inbox']);
  });

  it('L27 B5: waits while the old screen is still on the page', () => {
    const t = setup();
    t.loaded();
    t.frame();
    t.frame();
    t.renderSlowly();
    t.go(at('/tasks', '/tasks'));
    t.frame();
    t.frame();
    expect(t.marks).not.toContain('route:/tasks');
    t.commit('/tasks');
    t.frame();
    t.frame();
    expect(t.marks).toContain('route:/tasks');
  });

  it('waits for a placeholder that no query explains', () => {
    const t = setup();
    t.loaded();
    t.placeholder(true);
    t.frame();
    t.frame();
    expect(t.marks).toEqual([]);
    t.placeholder(false);
    t.frame();
    t.frame();
    expect(t.marks).toContain('route:/home');
  });

  it('asks for no frame when the screen is there, after it gave up, and after the stop', () => {
    const t = setup();
    t.loaded();
    t.frame();
    t.frame();
    expect(t.frames).toHaveLength(0);
    t.placeholder(true);
    t.go(at('/inbox', '/inbox'));
    t.frame();
    expect(t.frames).toHaveLength(1);
    t.wait(30_001);
    t.frame();
    expect(t.frames).toHaveLength(0);
    t.stop();
    t.go(at('/tasks', '/tasks'));
    expect(t.frames).toHaveLength(0);
    expect(t.marks).toEqual(['route:/home', 'interactive']);
  });

  it('names a route by its pattern, never by an id', () => {
    expect(routeName(at('/chat/cnv_01', '/chat/:conversationId'))).toBe(
      'route:/chat/:conversationid',
    );
    expect(routeName(at('/settings/privacy', '/settings', 'privacy'))).toBe(
      'route:/settings/privacy',
    );
  });
});
