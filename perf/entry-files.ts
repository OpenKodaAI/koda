import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The scripts a file imports before it runs. `import()` is not one of them. */
function imports(source: string): string[] {
  const found = source.matchAll(
    /(?:^|[;}\n])\s*import\s*(?:[^"'`()]*?from\s*)?["'`]\.\/([^"'`]+\.js)["'`]/g,
  );
  return [...found].map(([, name]) => `assets/${String(name)}`);
}

/** The scripts that run before the first screen of a build: those of its page and what they import. */
export function entryFiles(dist: string): Set<string> {
  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  const all = new Set<string>();
  const add = (file: string) => {
    if (all.has(file)) return;
    all.add(file);
    imports(readFileSync(join(dist, file), 'utf8')).forEach(add);
  };
  for (const [, file] of html.matchAll(/(?:src|href)="(?:\.?\/)?(assets\/[^"]+\.js)"/g))
    add(String(file));
  return all;
}
