import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { hasSideEffects } from '../../vite.shared';

/**
 * The bundler leaves a module of ours out when nothing uses what it exports (`hasSideEffects`). So a
 * module that somebody imports only for what it does must be named there.
 */
const root = resolve(import.meta.dirname, '../..');
const files = ['src/renderer/src', 'src/contracts'].flatMap((folder) =>
  readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' })
    .map((name) => `${folder}/${name.replaceAll('\\', '/')}`)
    .filter((name) => /\.tsx?$/.test(name) && !/([.-]test|fixture|test-setup)\.tsx?$/.test(name)),
);
const sources = new Map(
  files.map((name) => [
    name,
    ts.createSourceFile(name, readFileSync(join(root, name), 'utf8'), ts.ScriptTarget.Latest, true),
  ]),
);

it('names each script that is imported only for what it does', () => {
  const bare = [...sources].flatMap(([name, source]) =>
    source.statements.flatMap((statement) => {
      if (!ts.isImportDeclaration(statement) || statement.importClause) return [];
      const target = (statement.moduleSpecifier as ts.StringLiteral).text;
      if (target.endsWith('.css')) return [];
      return [{ name, target: target.replace(/^@\//, `${root}/src/renderer/src/`) }];
    }),
  );
  expect(bare.length).toBeGreaterThan(0);
  expect(bare.filter(({ target }) => !hasSideEffects(`${target}.ts`))).toEqual([]);
});

it('knows each module that acts when it loads', () => {
  const acting = [...sources].flatMap(([name, source]) =>
    source.statements.some(
      (statement) =>
        ts.isExpressionStatement(statement) &&
        !ts.isStringLiteral(statement.expression) &&
        !hasSideEffects(`${root}/${name}`),
    )
      ? [name]
      : [],
  );
  // Each of these acts for its own exports, so it is needed exactly when one of them is used. The
  // service worker is an entry of its own. A new one belongs here, or in `LOADS`.
  expect(acting.sort()).toEqual([
    'src/renderer/src/design-system/primitives/toast-store.ts',
    'src/renderer/src/features/chat/components/blocks/use-blocks-t.ts',
    'src/renderer/src/service-worker.ts',
    'src/renderer/src/services/data/runtime.ts',
    'src/renderer/src/shared/preferences/preferences-store.ts',
  ]);
});
