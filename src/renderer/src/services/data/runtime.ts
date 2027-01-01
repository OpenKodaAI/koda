import { ulid } from 'ulid';
import { KODA_TARGET, pageSearch, readStartupParams } from '../target';
import { createTransport, selectTransport, shareTransport } from '../transport';
import { lazyTransport } from '../transport/lazy';
import { DataLayer } from './data-layer';

let layer: DataLayer | undefined;

shareTransport(() => layer?.transport);

/**
 * This window's data layer, created and started on first use (L30 §5.8 step 2): the transport of
 * the build target (§5.1), then `system.boot`. Nothing connects until a feature reads Core data
 * or the app calls this at start-up.
 */
export function getDataLayer(): DataLayer {
  if (layer) return layer;
  const params = readStartupParams(pageSearch());
  const kind = selectTransport(KODA_TARGET, params);
  layer = new DataLayer({
    transport: lazyTransport(kind, createTransport(KODA_TARGET, params)),
    target: KODA_TARGET,
    newId: () => ulid(),
  });
  layer.start();
  return layer;
}

/** The data layer if one was started (`coreClient` reuses its transport). */
export function currentDataLayer(): DataLayer | undefined {
  return layer;
}

/** Tests only: replaces (or clears) the window's data layer. */
export function setDataLayerForTests(next: DataLayer | undefined): void {
  layer?.dispose();
  layer = next;
}
