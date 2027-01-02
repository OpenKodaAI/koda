import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';
import { limits } from './test/setup/patience';
import { mockConnectionDefine, rendererConfig, rendererRoot, testHooksDefine } from './vite.shared';

const contracts = resolve(import.meta.dirname, 'src/contracts');
/** Unit and contract tests run with the test hooks on (fake brand, fake provider base). */
const egressGuard = resolve(import.meta.dirname, 'test/setup/egress-guard.ts');
const gitConfig = resolve(import.meta.dirname, 'test/setup/git-config.ts');
const waits = resolve(import.meta.dirname, 'test/setup/waits.ts');
const screenWaits = resolve(import.meta.dirname, 'test/setup/screen-waits.ts');
const define = { ...testHooksDefine(true), ...mockConnectionDefine() };
/**
 * Projects (RECONCILIATION R13): `web` runs the renderer tests in jsdom; `node` runs the Core and
 * contract-package and Electron-main (pure parts) tests in plain Node, in forked processes because of the native SQLite driver.
 * `contract` runs the contract suites of `test/contract/**` (L28 §5.4) the same way, mock leg
 * only (`pnpm test:contract`); `contract-real` runs them with the real-Core leg as well
 * (`pnpm test:contract:real`, after a test build). `pnpm test` leaves both out. `relay` runs the
 * tests of the workspace packages (L24 §5.8). `helpers` runs the C programs of `helpers/` after
 * `scripts/helpers.mjs` built them, so it needs a compiler and is not in `pnpm test` either. `node`, `relay` and `contract` load the egress guard
 * (`test/setup/egress-guard.ts`); `smoke` (real vendors, opt-in) does not.
 */
export default defineConfig({
  test: {
    projects: [
      {
        ...rendererConfig,
        test: {
          name: 'web',
          ...limits,
          root: rendererRoot,
          environment: 'jsdom',
          globals: true,
          setupFiles: ['./src/test-setup.ts', waits, ...(process.env.CI ? [screenWaits] : [])],
          include: ['src/**/*.test.{ts,tsx}'],
          css: false,
        },
      },
      {
        resolve: { alias: { '@koda/contracts': contracts } },
        define,
        test: {
          name: 'node',
          globalSetup: [resolve(import.meta.dirname, 'test/setup/reader.ts')],
          ...limits,
          ...(process.env.CI && ['darwin', 'linux'].includes(process.platform)
            ? { env: { KODA_REQUIRE_SANDBOX: '1' } }
            : {}),
          root: import.meta.dirname,
          environment: 'node',
          include: [
            'src/core/**/*.test.ts',
            'src/contracts/**/*.test.ts',
            'src/main/**/*.test.ts',
            'src/driver/**/*.test.ts',
            'src/preload/**/*.test.ts',
            'test/{lint,vite,i18n,setup,property,fake-model,fake-provider-http,fake-ssh,fixtures,host-bundle}/**/*.test.ts',
            // The rules of the measurements. The measurements themselves are `*.perf.ts`.
            'perf/**/*.test.ts',
          ],
          setupFiles: [egressGuard, gitConfig, waits],
          pool: 'forks',
        },
      },
      {
        test: {
          name: 'relay',
          ...limits,
          root: import.meta.dirname,
          environment: 'node',
          include: ['packages/*/src/**/*.test.ts'],
          setupFiles: [egressGuard, gitConfig, waits],
          pool: 'forks',
        },
      },
      {
        resolve: { alias: { '@koda/contracts': contracts } },
        define,
        test: {
          name: 'contract',
          ...limits,
          root: import.meta.dirname,
          environment: 'node',
          include: ['test/contract/**/*.contract.ts'],
          setupFiles: [egressGuard, gitConfig, waits],
          pool: 'forks',
        },
      },
      {
        resolve: { alias: { '@koda/contracts': contracts } },
        define,
        test: {
          name: 'contract-real',
          // Every case starts a Core as a program of its own, some of them two, and that takes seconds.
          ...limits,
          testTimeout: Math.max(30_000, limits.testTimeout),
          // Recovery boots two Cores under the same deadline, including on single-CPU hosts.
          maxWorkers: 1,
          root: import.meta.dirname,
          environment: 'node',
          include: ['test/contract/**/*.contract.ts'],
          setupFiles: [egressGuard, gitConfig, waits],
          pool: 'forks',
          // The real-Core leg (L28 §5.4): needs the test build (`electron-vite build --mode test`,
          // which `pnpm test:contract:real` runs) so the Core honours KODA_TEST_PROVIDER_BASE.
          env: { KODA_CONTRACT_REAL: '1' },
        },
      },
      {
        resolve: { alias: { '@koda/contracts': contracts } },
        define,
        test: {
          name: 'helpers',
          ...limits,
          root: import.meta.dirname,
          environment: 'node',
          include: ['test/helpers/**/*.test.ts'],
          setupFiles: [egressGuard, gitConfig, waits],
          pool: 'forks',
        },
      },
      {
        resolve: { alias: { '@koda/contracts': contracts } },
        define,
        test: {
          // Tests against OpenSSH in a container (R4468): `pnpm test:ssh`, which needs Docker, and
          // the CI job `ssh`. They are not in `pnpm test`.
          name: 'ssh',
          // One container after the other: each holds the machine while it installs and restarts.
          maxWorkers: 1,
          root: import.meta.dirname,
          environment: 'node',
          include: ['src/core/**/*.ssh.ts', 'test/ssh-container/**/*.ssh.ts'],
          setupFiles: [egressGuard, gitConfig, waits],
          ...limits,
          testTimeout: 60_000,
          pool: 'forks',
        },
      },
      {
        resolve: { alias: { '@koda/contracts': contracts } },
        define,
        test: {
          // The same against the OpenSSH Server of a hosted Windows runner: the CI job
          // `ssh-windows` prepares it with `test/ssh-windows/setup.ps1`.
          name: 'ssh-windows',
          maxWorkers: 1,
          root: import.meta.dirname,
          environment: 'node',
          include: ['src/core/**/*.ssh-win.ts', 'test/ssh-windows/**/*.ssh-win.ts'],
          setupFiles: [egressGuard, gitConfig, waits],
          ...limits,
          testTimeout: 60_000,
          pool: 'forks',
        },
      },
      {
        resolve: { alias: { '@koda/contracts': contracts } },
        define,
        test: {
          // Opt-in calls to real vendors with real keys (L28 §5.8): `pnpm test:smoke` only, never
          // in `pnpm test`, never on forks; no egress guard.
          name: 'smoke',
          root: import.meta.dirname,
          environment: 'node',
          include: ['test/smoke/**/*.smoke.ts'],
          pool: 'forks',
        },
      },
    ],
  },
});
