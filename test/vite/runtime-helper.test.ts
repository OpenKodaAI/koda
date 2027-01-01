import { resolve } from 'node:path';
import { build, type Rollup } from 'vite';
import { expect, it } from 'vitest';
import electron from '../../electron.vite.config';

const root = resolve(import.meta.dirname, '../..');

it.each([
  { command: 'serve', mode: 'development', dev: true },
  { command: 'build', mode: 'test', dev: true },
  { command: 'build', mode: 'production', dev: false },
] as const)(
  'L29 §5.2 binds the $command/$mode helper to the intended interpreter',
  async ({ command, mode, dev }) => {
    const { main } = electron({ command, mode });
    expect(main?.build?.rollupOptions?.input).toHaveProperty(
      'koda-hook',
      resolve(root, 'src/core/host/runtime-helper-entry.ts'),
    );
    if (!main?.resolve || !main.define) throw new Error('missing main config');
    const out = await build({
      root,
      configFile: false,
      logLevel: 'silent',
      resolve: main.resolve,
      define: main.define,
      build: {
        write: false,
        ssr: resolve(root, 'src/core/host/runtime-helper.ts'),
        target: 'node22',
      },
    });
    const results = (Array.isArray(out) ? out : [out]) as Rollup.RollupOutput[];
    const js = results
      .flatMap((o) => o.output)
      .map((item) => (item.type === 'chunk' ? item.code : ''))
      .join('\n');
    expect(js).toContain('koda-hook.js');
    expect(js).not.toContain('ELECTRON_RUN_AS_NODE');
    expect(js.includes(JSON.stringify(process.execPath).slice(1, -1))).toBe(dev);
  },
);
