import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { toKodaError, type KodaError } from '@koda/contracts/errors';
import type {
  CommandPath,
  CommandValue,
  InputOf,
  OutputOf,
  QueryPath,
  StreamPath,
} from '../procedures';
import type { RunCommandOptions } from './commands';
import type { ConnectionView } from './connection';
import type { DataLayer } from './data-layer';
import type { Page, QuerySnapshot, QueryStatus } from './entry';
import { frameView } from './frame-view';
import { queryKey } from './keys';
import { getDataLayer } from './runtime';
import type { FrameHandler } from './streams';

const DataLayerContext = createContext<DataLayer | undefined>(undefined);

/** Injects a data layer (tests, storybook-like galleries); the app uses the window's own. */
export function DataLayerProvider({ layer, children }: { layer: DataLayer; children: ReactNode }) {
  return <DataLayerContext.Provider value={layer}>{children}</DataLayerContext.Provider>;
}

export function useDataLayer(): DataLayer {
  return useContext(DataLayerContext) ?? getDataLayer();
}

const LOADING: QuerySnapshot = {
  status: 'loading',
  data: undefined,
  error: undefined,
  refetching: false,
  pages: [],
};
const IDLE = () => () => {};

export interface QueryResult<T> {
  status: QueryStatus;
  data: T | undefined;
  error: KodaError | undefined;
  refetching: boolean;
  refetch: () => Promise<void>;
}

/** The same input object for as long as its stable JSON (`key`) is the same. */
function useStableInput<T>(input: T, key: string): T {
  // `key` is the stable JSON of `input`: a new object with equal content keeps the old identity.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- key covers input
  return useMemo(() => input, [key]);
}

/** Keeps the latest value in a ref, written after render. */
function useLatest<T>(value: T): { readonly current: T } {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}

/** Reads the cache entry of `(path, input)`, subscribing while mounted (L30 §3, §5.6). */
function useEntry(path: QueryPath, input: unknown, enabled: boolean) {
  const layer = useDataLayer();
  const key = queryKey(path, input);
  const stableInput = useStableInput(input, key);
  const subscribe = useCallback(
    (onChange: () => void) =>
      enabled ? layer.cache.subscribe(path, stableInput, onChange) : IDLE(),
    [layer, path, stableInput, enabled],
  );
  const frame = useMemo(
    () =>
      enabled && path === 'artifacts.frameUrl'
        ? frameView(layer.cache, key, stableInput)
        : undefined,
    [enabled, path, layer, key, stableInput],
  );
  const snapshot = useSyncExternalStore(
    frame?.subscribe ?? subscribe,
    () => (frame ? frame.snapshot() : layer.cache.peek(key)?.snapshot) ?? LOADING,
  );
  const refetch = useCallback(() => layer.cache.refetch(key), [layer, key]);
  return { snapshot, key, layer, refetch: frame?.refetch ?? refetch };
}

export interface UseQueryOptions<T, S> {
  enabled?: boolean;
  /** Runs on the data (view mappers, §5.3); memoised per data identity. */
  select?: (data: T) => S;
}

export function useQuery<P extends QueryPath, S = OutputOf<P>>(
  path: P,
  input: InputOf<P>,
  options: UseQueryOptions<OutputOf<P>, S> = {},
): QueryResult<S> {
  const { snapshot, refetch } = useEntry(path, input, options.enabled ?? true);
  const select = options.select;
  const data = useMemo(
    () =>
      snapshot.data === undefined || !select ? snapshot.data : select(snapshot.data as OutputOf<P>),
    // The mapper is expected to be stable; data identity drives re-selection.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- select is a mapper, not state
    [snapshot.data],
  ) as S | undefined;
  return {
    status: snapshot.status,
    data,
    error: snapshot.error,
    refetching: snapshot.refetching,
    refetch,
  };
}

export interface PagedQueryResult<I> {
  status: QueryStatus;
  items: I[];
  hasMore: boolean;
  fetchNext: () => Promise<void>;
  refetch: () => Promise<void>;
  refetching: boolean;
  error: KodaError | undefined;
}

type ItemOf<P extends QueryPath> = OutputOf<P> extends { items: (infer I)[] } ? I : never;

export function usePagedQuery<P extends QueryPath>(
  path: P,
  input: InputOf<P>,
): PagedQueryResult<ItemOf<P>> {
  const { snapshot, key, layer, refetch } = useEntry(path, input, true);
  const items = useMemo(
    () => (snapshot.pages as Page<ItemOf<P>>[]).flatMap((page) => page.items),
    [snapshot.pages],
  );
  const fetchNext = useCallback(() => layer.cache.fetchNext(key), [layer, key]);
  return {
    status: snapshot.status,
    items,
    hasMore: Boolean(snapshot.pages.at(-1)?.nextCursor),
    fetchNext,
    refetch,
    refetching: snapshot.refetching,
    error: snapshot.error,
  };
}

/** A shared, ref-counted stream subscription with cursor (L30 §5.7). */
export function useStream<P extends StreamPath>(
  path: P,
  input: InputOf<P>,
  onFrame: FrameHandler,
): void {
  const layer = useDataLayer();
  const handler = useLatest(onFrame);
  const stableInput = useStableInput(input, queryKey(path, input));
  useEffect(
    () =>
      layer.subscribeStream(path, stableInput as Record<string, unknown>, (frame) =>
        handler.current(frame),
      ),
    [layer, path, stableInput, handler],
  );
}

/** `saved` lasts 1.5 s (L26 §4.2). */
export const SAVED_MS = 1_500;

export type CommandUiState = 'idle' | 'pending' | 'saved' | 'error';

export function useCommand<P extends CommandPath>(
  path: P,
  options: RunCommandOptions<InputOf<P>> = {},
): {
  run: (input: InputOf<P>) => Promise<CommandValue<P> | undefined>;
  state: CommandUiState;
  error: KodaError | undefined;
} {
  const layer = useDataLayer();
  const [state, setState] = useState<CommandUiState>('idle');
  const [error, setError] = useState<KodaError | undefined>();
  const optionsRef = useLatest(options);
  const calls = useRef(0);
  useEffect(() => {
    if (state !== 'saved') return;
    const timer = window.setTimeout(() => setState('idle'), SAVED_MS);
    return () => window.clearTimeout(timer);
  }, [state]);
  const run = useCallback(
    async (input: InputOf<P>) => {
      const call = ++calls.current;
      setState('pending');
      setError(undefined);
      try {
        const value = await layer.runCommand(path, input, optionsRef.current);
        if (call === calls.current) setState('saved');
        return value as CommandValue<P>;
      } catch (caught) {
        if (call === calls.current) {
          setState('error');
          setError(toKodaError(caught));
        }
        return undefined;
      }
    },
    [layer, path, optionsRef],
  );
  return { run, state, error };
}

/** `runCommand` outside React (stores, legacy migration). */
export function runCommand<P extends CommandPath>(
  path: P,
  input: InputOf<P>,
  options?: RunCommandOptions<InputOf<P>>,
): Promise<CommandValue<P>> {
  return getDataLayer().runCommand(path, input, options) as Promise<CommandValue<P>>;
}

/** A fresh idempotency key from the window's data layer (shared by a command's repeats). */
export function newCommandKey(): string {
  return getDataLayer().newKey();
}

export function prefetch<P extends QueryPath>(path: P, input: InputOf<P>): Promise<void> {
  return getDataLayer().cache.prefetch(path, input);
}

export function seedCache<P extends QueryPath>(
  path: P,
  input: InputOf<P>,
  value: OutputOf<P>,
): void {
  getDataLayer().cache.seed(path, input, value);
}

export function useConnection(): ConnectionView {
  const layer = useDataLayer();
  const subscribe = useCallback(
    (onChange: () => void) => layer.connection.onChange(onChange),
    [layer],
  );
  return useSyncExternalStore(subscribe, () => layer.connection.current);
}

/** The "Reconnecting…" banner shows once `reconnecting` has lasted 1 s (L30 §5.5). */
export const BANNER_DELAY_MS = 1_000;

export function useReconnectingBanner(): boolean {
  const view = useConnection();
  // The `since` of the reconnecting spell that has lasted 1 s; a new spell starts unannounced.
  const [lateSince, setLateSince] = useState<number | undefined>();
  useEffect(() => {
    if (view.state !== 'reconnecting') return;
    const since = view.since;
    const timer = window.setTimeout(() => setLateSince(since), BANNER_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [view.state, view.since]);
  return view.state === 'reconnecting' && lateSince === view.since;
}
