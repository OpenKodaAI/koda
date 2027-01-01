/** The newest `max` items. */
export function last<T>(max: number) {
  const items: T[] = [];
  return {
    push(item: T): void {
      items.push(item);
      if (items.length > max) items.shift();
    },
    all: (): T[] => [...items],
  };
}
export type Last<T> = ReturnType<typeof last<T>>;
