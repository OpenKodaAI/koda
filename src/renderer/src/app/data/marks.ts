import type { DataLayer } from '@/services';

/** A screen that is still not there after this long gets no mark. */
const GIVE_UP_MS = 30_000;

type Router = {
  state: RouteState;
  subscribe(listener: (state: RouteState) => void): () => void;
};
interface RouteState {
  location: { pathname: string };
  matches: readonly { route: { path?: string } }[];
}

export interface MarkPorts {
  router: Router;
  /** The address of the screen on the page. It is behind the router while a screen renders. */
  shown(): string;
  cache: Pick<DataLayer['cache'], 'all'>;
  /** The page, to see a placeholder that no query explains. */
  page: Pick<Document, 'querySelector'>;
  now(): number;
  nextFrame(run: () => void): void;
  idle(run: () => void): void;
  mark(name: string): void;
}

/** The route as the program names it, so a mark never has an id of the person's work. */
export function routeName({ matches }: RouteState): string {
  const path = matches.flatMap(({ route }) => route.path ?? []).join('/');
  return `route:/${path.replace(/^\/+/, '')}`.toLowerCase().slice(0, 64);
}

/** Every mounted query has an answer and no placeholder is on the screen. */
function painted({ cache, page }: MarkPorts): boolean {
  return (
    page.querySelector('main') !== null &&
    page.querySelector('main [data-skeleton]') === null &&
    !cache.all().some((entry) => entry.subscribers > 0 && entry.status === 'loading')
  );
}

/**
 * The renderer's marks of L27 §3. `route:/…` is the first frame in which a screen shows its data,
 * and `interactive` is the first idle moment after the first such frame. It asks for frames only
 * while a screen loads, so an idle window has none (B12).
 */
export function startMarks(ports: MarkPorts): () => void {
  let interactive = false;
  let current = '';
  let turn = 0;

  const follow = (state: RouteState) => {
    const place = state.location.pathname;
    if (place === current) return;
    current = place;
    const mine = ++turn;
    const since = ports.now();
    const look = () => {
      if (mine !== turn || ports.now() - since > GIVE_UP_MS) return;
      if (ports.shown() !== place || !painted(ports)) return ports.nextFrame(look);
      // The frame that shows it is the one after this check.
      ports.nextFrame(() => {
        if (mine !== turn) return;
        ports.mark(routeName(state));
        if (interactive) return;
        interactive = true;
        ports.idle(() => ports.mark('interactive'));
      });
    };
    ports.nextFrame(look);
  };
  follow(ports.router.state);
  const stop = ports.router.subscribe(follow);
  return () => {
    turn += 1;
    stop();
  };
}
