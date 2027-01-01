/**
 * How long a device that is here may be trusted with something that outlives one call: input to a
 * terminal (L24 §3.4). The signal of a device ends with its last connection, its pairing, a scope
 * that it loses, or the kill switch, and what was given on it does not come back.
 */
export function createLifetimes(connected: (deviceId: string) => boolean) {
  const live = new Map<string, AbortController>();
  function end(deviceId: string): void {
    const controller = live.get(deviceId);
    live.delete(deviceId);
    controller?.abort();
  }
  return {
    /** The same signal as long as it holds. Undefined for a device that is not here. */
    of(deviceId: string): AbortSignal | undefined {
      if (!connected(deviceId)) return undefined;
      const known = live.get(deviceId) ?? new AbortController();
      live.set(deviceId, known);
      return known.signal;
    },
    end,
    endAll(): void {
      for (const id of [...live.keys()]) end(id);
    },
  };
}
export type Lifetimes = ReturnType<typeof createLifetimes>;
