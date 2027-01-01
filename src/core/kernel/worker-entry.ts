/** Vite puts shared modules under chunks, but every worker is a top-level entry. */
export function workerEntry(moduleUrl: string, source: string, built: string) {
  const module = new URL(moduleUrl);
  if (module.pathname.endsWith('.ts')) return new URL(source, module);
  const base = new URL('.', module);
  return new URL(base.pathname.endsWith('/chunks/') ? '../' + built : built, base);
}
