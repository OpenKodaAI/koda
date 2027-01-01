import { lazy, Suspense, useState, type ComponentType, type ReactElement } from 'react';

const loads = new Set<() => Promise<unknown>>();

/**
 * A component whose code is a file of its own (L27 §5.2 B19). It loads when it is drawn first, or
 * before that with `preloadParts`. `wait` is what stands in its place until then.
 */
export function lazyPart<Name extends string, Props extends object>(
  load: () => Promise<Record<Name, ComponentType<Props>>>,
  name: Name,
  wait: ReactElement | null = null,
): ComponentType<Props> {
  let loaded: ComponentType<Props> | undefined;
  const read = async () => (loaded ??= (await load())[name]);
  loads.add(read);
  const Later = lazy(async () => ({ default: await read() })) as unknown as ComponentType<Props>;
  return function Part(props: Props) {
    // Chosen once, so a part that is open keeps its state when its code turns out to be loaded.
    const [Ready] = useState(() => loaded);
    return Ready ? (
      <Ready {...props} />
    ) : (
      <Suspense fallback={wait}>
        <Later {...props} />
      </Suspense>
    );
  };
}

/**
 * The element of a route. Its placeholder has the mark of every other one, so a screen counts as
 * drawn only when its code is there.
 */
export function lazyPage<Name extends string>(
  load: () => Promise<Record<Name, ComponentType>>,
  name: Name,
): ReactElement {
  const Page = lazyPart(load, name, <div data-skeleton aria-hidden />);
  return <Page />;
}

/** Loads the code of every part, one after the other, with a pause where `rest` makes one. */
export async function preloadParts(rest: () => Promise<void> = () => Promise.resolve()) {
  for (const load of loads) {
    await rest();
    // A part that cannot load says so when somebody opens it.
    await load().catch(() => undefined);
  }
}
