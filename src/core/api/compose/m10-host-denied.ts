import { KodaError } from '../../kernel';

/**
 * Every place that a denied entry of a host ever led to (L09 §5.9, R5440). A command can take a link
 * on the way away, and a look at that moment finds the entry itself. So a look adds places and never
 * takes one back. They go with their entry, or when the host is another machine.
 */

/**
 * A command can make a new link each time that somebody looks. Then nobody knows any more which place
 * is the real one, and nothing works on that host until the entry is taken from the list or Koda
 * starts again.
 */
export const MOST_PLACES = 64;

interface Known {
  machine: string;
  /** For each entry where it led. */
  places: Map<string, Set<string>>;
}

export function createDeniedPlaces() {
  const hosts = new Map<string, Known>();
  function on(hostId: string, machine: string): Known['places'] {
    let known = hosts.get(hostId);
    if (known?.machine !== machine) hosts.set(hostId, (known = { machine, places: new Map() }));
    return known.places;
  }
  return {
    add(hostId: string, machine: string, entry: string, found: readonly string[]): void {
      const all = on(hostId, machine);
      const places = all.get(entry) ?? new Set<string>();
      all.set(entry, places);
      // One more than there may be says that some are missing.
      for (const place of found)
        if (place !== entry && places.size <= MOST_PLACES) places.add(place);
    },
    /** Forgets what a person took from the list, and refuses when places of an entry are missing. */
    check(hostId: string, machine: string, entries: readonly string[]): void {
      const all = on(hostId, machine);
      const listed = new Set(entries);
      for (const entry of all.keys()) if (!listed.has(entry)) all.delete(entry);
      if ([...all.values()].some((places) => places.size > MOST_PLACES))
        throw new KodaError('guardrail.denied', {
          params: { reason: 'denylisted_path' },
          detail: 'a denied path of the host led to too many places',
        });
    },
    of(hostId: string, machine: string, entries: readonly string[]): string[] {
      const all = on(hostId, machine);
      return entries.flatMap((entry) => [...(all.get(entry) ?? [])]);
    },
  };
}
