import { createRequire } from 'node:module';

const load = createRequire(import.meta.url);

/**
 * A package that the Core loads when somebody needs it first, and not when it starts (L01 §5.2,
 * R5501). Only for a package with a CommonJS entry point. No import names such a package, so the
 * bundle for a host has it in a list of its own (`scripts/host-bundle/trace.ts`).
 */
export function onDemand<T>(name: string): () => T {
  let loaded: T | undefined;
  return () => (loaded ??= load(name) as T);
}
