import js from '@eslint/js';
import boundaries from 'eslint-plugin-boundaries';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const renderer = 'src/renderer/src';

/** Time and randomness come from the kernel in Core logic (AGENTS.md rule 4). */
const nondeterminism = [
  {
    selector: "CallExpression[callee.object.name='Date'][callee.property.name='now']",
    message: 'Use the injected Clock (core/kernel/clock).',
  },
  {
    selector: "NewExpression[callee.name='Date'][arguments.length=0]",
    message: 'Use the injected Clock (core/kernel/clock).',
  },
  {
    selector: "CallExpression[callee.object.name='Math'][callee.property.name='random']",
    message: 'Use an injected random source (core/kernel/ids).',
  },
];

/** L26 §5.5: a screen writes dates and numbers as the person set them, so one place does it. */
const ownFormats = [
  {
    selector: "NewExpression[callee.object.name='Intl'][callee.property.name='DateTimeFormat']",
    message: 'Use useDates() of shared/preferences (L26 §5.5).',
  },
  {
    selector: "CallExpression[callee.object.name='Intl'][callee.property.name='DateTimeFormat']",
    message: 'Use useDates() of shared/preferences (L26 §5.5).',
  },
  {
    selector: 'CallExpression[callee.property.name=/^toLocale(Date|Time)?String$/]',
    message: 'Use useDates() of shared/preferences, or formatNumber of shared/lib/format.',
  },
];

/**
 * Process-side boundaries (L30 §5.12): `contracts` imports only itself (plus zod and
 * @orpc/contract); Core modules import other modules only through `index.ts`/`ports.ts`; the
 * Core never imports Electron or the renderer; main and preload import contracts and themselves.
 */
function coreConfig() {
  const core = 'src/core';
  return [
    {
      files: ['src/{contracts,core,main,preload,driver}/**/*.ts'],
      plugins: { boundaries },
      settings: {
        'boundaries/include': ['src/{contracts,core,main,preload,driver}/**/*'],
        'boundaries/elements': [
          { type: 'contracts', pattern: 'src/contracts/**' },
          { type: 'core-kernel', pattern: `${core}/kernel/**` },
          { type: 'core-api', pattern: `${core}/api/**` },
          { type: 'core-host', pattern: `${core}/host/**` },
          // Each area of `core/work` (L17 to L19, L25) is a module of its own. The first match wins.
          { type: 'core-module', pattern: `${core}/work/*`, capture: ['module'] },
          // The same for what only the Core of a host does (L24b §5.12 to §5.33, R4871).
          { type: 'core-module', pattern: `${core}/host-side/*`, capture: ['module'] },
          { type: 'core-module', pattern: `${core}/*`, capture: ['module'] },
          { type: 'main', pattern: 'src/main/**' },
          { type: 'preload', pattern: 'src/preload/**' },
          // The process that moves the pointer (L23 §5.4). Main starts it by its path.
          { type: 'driver', pattern: 'src/driver/**' },
        ],
        'import/resolver': { typescript: { project: './tsconfig.core.json' } },
      },
      rules: {
        'boundaries/dependencies': [
          'error',
          {
            default: 'disallow',
            policies: [
              allow('contracts', ['contracts']),
              allow('core-kernel', ['core-kernel', 'contracts']),
              {
                from: { element: { type: 'core-module' } },
                allow: {
                  to: {
                    element: {
                      type: 'core-module',
                      captured: { module: '{{ from.element.captured.module }}' },
                    },
                  },
                },
              },
              {
                from: { element: { type: 'core-module' } },
                allow: {
                  to: {
                    element: { type: 'core-module', fileInternalPath: ['index.ts', 'ports.ts'] },
                  },
                },
              },
              allow('core-module', ['core-kernel', 'contracts']),
              allow('core-api', ['core-api', 'core-kernel', 'contracts']),
              {
                // `reads.ts` holds the reads of a module for the reader threads (L02 §5.3).
                from: { element: { type: 'core-api' } },
                allow: {
                  to: {
                    element: {
                      type: 'core-module',
                      fileInternalPath: ['index.ts', 'ports.ts', 'reads.ts'],
                    },
                  },
                },
              },
              allow('core-host', ['core-host', 'core-api', 'core-kernel', 'contracts']),
              // Test helpers: only test files may reach `db/testing.ts` (migratedTestDb),
              // `hosts/posix/testing.ts` (a host on this computer) and `api/testing.ts`
              // (openTestCore), so modules share one helper instead of copies.
              {
                from: {
                  element: { types: ['core-module', 'core-api', 'core-host'] },
                  file: { path: '**/*.{test,ssh,ssh-win}.ts' },
                },
                allow: {
                  to: [
                    {
                      element: {
                        type: 'core-module',
                        captured: { module: 'db' },
                        fileInternalPath: 'testing.ts',
                      },
                    },
                    {
                      element: {
                        type: 'core-module',
                        captured: { module: 'hosts' },
                        fileInternalPath: 'posix/testing.ts',
                      },
                    },
                    { element: { type: 'core-api', fileInternalPath: 'testing.ts' } },
                  ],
                },
              },
              allow('main', ['main', 'contracts']),
              allow('preload', ['preload', 'contracts']),
              allow('driver', ['driver', 'contracts']),
            ],
          },
        ],
      },
    },
    {
      files: ['src/contracts/**/*.ts'],
      rules: {
        'no-restricted-imports': [
          'error',
          {
            patterns: [
              {
                regex: '^(?!(zod|@orpc/contract)(/.*)?$|\\.{1,2}/)',
                message: 'src/contracts imports only zod, @orpc/contract and its own files.',
              },
            ],
          },
        ],
      },
    },
    {
      files: [`${core}/**/*.ts`],
      rules: { 'no-restricted-imports': ['error', coreImportRules({ network: false })] },
    },
    {
      // M2 breakdown §2.6, §4.1 rule 4: only provider-net (and the dev-attach listener) reaches
      // the network and the model SDKs; every other module goes through provider-net's ports.
      files: NETWORK_FILES,
      rules: { 'no-restricted-imports': ['error', coreImportRules({ network: true })] },
    },
    {
      // The shared fakes of `test/` (fake model, fake provider server) are for tests only.
      files: [`${core}/**/*.{test,ssh,ssh-win}.ts`],
      rules: {
        'no-restricted-imports': ['error', coreImportRules({ network: false, testHelpers: true })],
      },
    },
    {
      files: [`${core}/{host,provider-net,remote}/**/*.test.ts`],
      rules: {
        'no-restricted-imports': ['error', coreImportRules({ network: true, testHelpers: true })],
      },
    },
    {
      // L23 §5.1: only computer use drives a browser. Its tests serve the pages it opens.
      files: [`${core}/computer/**/*.ts`],
      rules: {
        'no-restricted-imports': ['error', coreImportRules({ network: false, browser: true })],
      },
    },
    {
      files: [`${core}/computer/**/*.test.ts`],
      rules: {
        'no-restricted-imports': [
          'error',
          coreImportRules({ network: true, testHelpers: true, browser: true }),
        ],
      },
    },
    {
      // L24b §5.1: one folder holds the SSH client. Every other module asks for a channel.
      files: [`${core}/hosts/ssh/**/*.ts`],
      rules: { 'no-restricted-imports': ['error', coreImportRules({ network: true, ssh: true })] },
    },
    {
      files: [`${core}/hosts/ssh/**/*.{test,ssh,ssh-win}.ts`],
      rules: {
        'no-restricted-imports': [
          'error',
          coreImportRules({ network: true, testHelpers: true, ssh: true }),
        ],
      },
    },
    {
      // M3 breakdown §4.1 rule 1: only `ProcessSpawner` (core/processes) starts a child process.
      files: PROCESS_FILES,
      rules: {
        'no-restricted-imports': ['error', coreImportRules({ network: false, processes: true })],
      },
    },
    {
      files: [`${core}/**/*.ts`],
      ignores: [`${core}/kernel/**`],
      rules: {
        'no-restricted-syntax': ['error', ...nondeterminism],
        'no-restricted-globals': ['error', ...TIMER_GLOBALS, FETCH_GLOBAL],
      },
    },
    {
      files: [`${core}/kernel/**/*.ts`],
      rules: { 'no-restricted-globals': ['error', FETCH_GLOBAL] },
    },
    {
      files: NETWORK_FILES,
      rules: { 'no-restricted-globals': ['error', ...TIMER_GLOBALS] },
    },
  ];
}

const TIMER_GLOBALS = [
  { name: 'setTimeout', message: 'Use clock.setTimer (core/kernel/clock).' },
  { name: 'setInterval', message: 'Use clock.setTimer (core/kernel/clock).' },
];

const NETWORK_MESSAGE =
  'Only core/provider-net reaches the network or a model SDK (M2 breakdown §4.1); use its ports.';
const FETCH_GLOBAL = { name: 'fetch', message: NETWORK_MESSAGE };
/**
 * The Core files that may open sockets: provider-net, the dev-attach loopback listener, the
 * egress proxy (L09 §5.11: the loopback listener of sandboxed commands and its upstream dialer)
 * and the servers of remote access (L24 §5.2) and of the link of a host Core (L24b §5.14).
 */
const NETWORK_FILES = [
  'src/core/provider-net/**/*.ts',
  'src/core/host/dev-attach.ts',
  'src/core/egress-proxy/**/*.ts',
  'src/core/host-side/link/listener.ts',
  // The clock of a test build (R4472).
  'src/core/host/test-clock.ts',
  // The stream through SSH of its tests is one of this computer.
  'src/core/hosts/link/testing.ts',
  'src/core/remote/**/*.ts',
];

const PROCESS_MESSAGE =
  'Only core/processes starts child processes (M3 breakdown §4.1 rule 1); use its ProcessSpawner.';
/**
 * The Core files that may import `child_process`: core/processes, and the M1 first-boot profile
 * reader (`git config`, `id`; allow-listed env, L26 §5.3), which predates ProcessSpawner and moves
 * onto it when package P lands. The PTY host runs in a process of its own, without a spawner, and
 * asks `ps` for the members of a terminal's session (R4081). `detach.ts` starts this same program
 * again before there is a Core (L24b §5.13).
 */
const PROCESS_FILES = [
  'src/core/processes/**/*.ts',
  'src/core/settings/host-sources.ts',
  'src/core/host/terminal-session.ts',
  'src/core/host/detach.ts',
];

/**
 * The Core's import rule. `network: false` also forbids the network modules and model SDKs;
 * `testHelpers: false` forbids the shared fakes under `test/` (tests only); `processes: false`
 * forbids `child_process`; `browser: false` forbids `playwright-core`; `ssh: false` forbids `ssh2`.
 */
function coreImportRules({
  network,
  testHelpers = false,
  processes = false,
  browser = false,
  ssh = false,
}) {
  const patterns = [
    { group: ['electron/*', 'react', 'react-dom', 'react/*'], message: 'Not in the Core.' },
    { group: ['@/*', '**/renderer/**'], message: 'The Core never imports the renderer.' },
  ];
  const paths = [
    { name: 'electron', message: 'The Core runs in plain Node; never import electron.' },
  ];
  for (const name of ['robotjs', '@homebridge/dbus-native'])
    paths.push({ name, message: 'Only the driver process (src/driver) moves the pointer.' });
  if (!browser)
    paths.push({ name: 'playwright-core', message: 'Only core/computer drives a browser.' });
  if (!ssh) paths.push({ name: 'ssh2', message: 'Only core/hosts/ssh opens an SSH connection.' });
  if (!testHelpers) {
    patterns.push({
      group: [
        '**/test/fake-model',
        '**/test/fake-model/*',
        '**/test/fake-provider-http',
        '**/test/fake-provider-http/*',
      ],
      message: 'The shared fakes are for *.test.ts files only (M2 breakdown §2.6).',
    });
  }
  if (!processes) {
    paths.push({ name: 'child_process', message: PROCESS_MESSAGE });
    paths.push({ name: 'node:child_process', message: PROCESS_MESSAGE });
  }
  if (!network) {
    patterns.push({
      group: ['ai', 'ai/*', '@ai-sdk/*', '@openrouter/*'],
      message: NETWORK_MESSAGE,
    });
    for (const name of ['http', 'https', 'net', 'tls', 'http2', 'undici']) {
      paths.push({ name, message: NETWORK_MESSAGE });
      paths.push({ name: `node:${name}`, message: NETWORK_MESSAGE });
    }
  }
  return { paths, patterns };
}

/** Lets files of layer `from` import from the listed layers. */
const allow = (from, to) => ({
  from: { element: { type: from } },
  allow: { to: { element: { types: to } } },
});

/**
 * The contract files the renderer may import as values (L30 §5.12 rule 3): plain, Zod-free
 * constants and helpers. Every other `@koda/contracts` path is type-only (`import type`), so Zod
 * stays out of the renderer bundle.
 */
const CONTRACT_VALUE_IMPORTS = [
  'ids',
  'meta',
  'connection-meta',
  'code-meta',
  'context-data-meta',
  'work-meta',
  'work-rows',
  'automation-meta',
  'team-meta',
  'report-meta',
  'computer-meta',
  'remote-meta',
  'release-meta',
  'host-meta',
  'service-cards',
  'errors',
  'topics',
  'version',
  'desktop-ipc',
  'legacy-settings',
  'shortcuts',
  'lib/fuzzy',
  'lib/git-profiles',
  'lib/pull-query',
  'lib/attachment-input',
  'lib/form-answer',
  'lib/usage-cost',
  'integration-summary',
  'mcp-settings',
  'security/acp-env',
  'security/credential-check',
  'security/ip',
  'security/media-host',
  'security/deep-link',
  'security/external-url',
  'security/frame-csp',
  // M2: the zod-free brand table (default base URLs, key hints), shared with the Core.
  'providers/brands',
];

/**
 * Renderer import restrictions (L30 §5.12): no Zod and no oRPC server code; `@koda/contracts` is
 * type-only except `CONTRACT_VALUE_IMPORTS`; every `@orpc/*` package is type-only.
 * `orpcClientValues` lets the transport import the `@orpc/client` runtime.
 */
function rendererImportRules({ orpcClientValues = false } = {}) {
  const typesOnly = `Import contract types only (\`import type\`), so Zod stays out of the bundle. Value imports: @koda/contracts/{${CONTRACT_VALUE_IMPORTS.join(',')}}.`;
  return {
    paths: [
      { name: 'zod', message: 'The renderer never imports Zod; the Core validates.' },
      { name: '@orpc/server', message: 'Server code stays in src/core.' },
      { name: '@koda/contracts/host-bridge', message: 'Main ⇄ Core only.' },
    ],
    patterns: [
      {
        group: ['zod/*', '@orpc/server/*'],
        message: 'The renderer never imports Zod or oRPC server code.',
      },
      {
        regex: `^@koda/contracts(?!/(${CONTRACT_VALUE_IMPORTS.join('|')})$)(/.*)?$`,
        allowTypeImports: true,
        message: typesOnly,
      },
      {
        group: orpcClientValues ? ['@orpc/*', '!@orpc/client', '!@orpc/client/*'] : ['@orpc/*'],
        allowTypeImports: true,
        message: orpcClientValues
          ? 'Only the @orpc/client runtime is a value import here; other oRPC packages are types only.'
          : 'oRPC is types only outside services/transport.',
      },
      {
        regex: '^(\\.{1,2}/)+(.*/)?core(/|$)',
        message: 'The renderer never imports src/core; it talks to the Core over the contract.',
      },
    ],
  };
}

export default tseslint.config(
  {
    ignores: [
      '.claude/worktrees',
      '.koda-dev-data',
      'out',
      'dist-web',
      'release/**',
      'node_modules',
      'test-results',
      'playwright-report',
      'test-results-electron',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    rules: {
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      'no-console': ['error', { allow: ['warn', 'error'] }],
    },
  },
  {
    // The workspace packages stand alone: the relay runs on a machine without Koda (L24 §5.8).
    files: ['packages/*/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^@koda/contracts|^electron$|(^|/)\\.\\./(.*/)?(src|noise|relay)/',
              message: 'A package of packages/ imports only its own files and its dependencies.',
            },
          ],
        },
      ],
      'no-restricted-syntax': ['error', ...nondeterminism],
    },
  },
  {
    files: [`${renderer}/**/*.{ts,tsx}`],
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
      'jsx-a11y': jsxA11y,
      boundaries,
    },
    settings: {
      'boundaries/include': [`${renderer}/**/*`, 'src/contracts/**/*'],
      'boundaries/elements': [
        { type: 'app', pattern: `${renderer}/app/**` },
        { type: 'feature', pattern: `${renderer}/features/*`, capture: ['feature'] },
        { type: 'design-system', pattern: `${renderer}/design-system/**` },
        // Before `services`: the first matching element wins.
        { type: 'mock-core', pattern: `${renderer}/services/mock-core/**` },
        { type: 'services', pattern: `${renderer}/services/**` },
        { type: 'mocks', pattern: `${renderer}/mocks/**` },
        { type: 'domain', pattern: `${renderer}/domain/**` },
        { type: 'shared', pattern: `${renderer}/shared/**` },
        { type: 'entry', pattern: `${renderer}/*.{ts,tsx}` },
        { type: 'contracts', pattern: 'src/contracts/**' },
      ],
      'import/resolver': { typescript: { project: './tsconfig.web.json' } },
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      ...jsxA11y.flatConfigs.recommended.rules,
      'react-refresh/only-export-components': 'off',
      'jsx-a11y/no-autofocus': 'off',
      // Layering: see docs/architecture.md.
      'boundaries/dependencies': [
        'error',
        {
          default: 'disallow',
          policies: [
            allow('entry', ['app', 'design-system', 'shared', 'services', 'domain']),
            allow('app', ['app', 'feature', 'design-system', 'shared', 'services', 'domain']),
            allow('feature', ['feature', 'design-system', 'shared', 'services', 'domain']),
            allow('design-system', ['design-system', 'shared', 'domain']),
            // Only services/ reaches the mock Core (L30 §5.1 rule 1, §5.12 rule 4), tests included.
            allow('services', ['services', 'mock-core', 'mocks', 'domain', 'contracts']),
            allow('mock-core', ['mock-core', 'services', 'mocks', 'domain', 'contracts']),
            allow('mocks', ['mocks', 'domain']),
            allow('shared', ['shared', 'domain']),
            allow('domain', ['domain', 'contracts']),
            // Exception: tests are never bundled, so any renderer test may read a contract (e.g.
            // shared/i18n/errors checks both locales against ERROR_CATALOGUE). The import
            // restrictions below still apply to them.
            {
              from: { file: { path: '**/*.test.{ts,tsx}' } },
              allow: { to: { element: { type: 'contracts' } } },
            },
          ],
        },
      ],
      // Zod and the server side of the contract never reach the renderer bundle (L30 §5.12); the
      // renderer never imports the Core. Separate rule name, so the services/mocks override below
      // does not switch it off.
      '@typescript-eslint/no-restricted-imports': ['error', rendererImportRules()],
      // A feature reaches another feature only through its public index.ts.
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@/features/*/*'],
              message: "Import from the feature's index: '@/features/<name>'.",
            },
            {
              group: ['@/mocks', '@/mocks/*'],
              message: 'Features read data through @/services, never mocks.',
            },
            {
              group: ['@/services/mock-core', '@/services/mock-core/*'],
              message: 'Only services/ selects the mock Core (L30 §5.12).',
            },
          ],
        },
      ],
    },
  },
  ...coreConfig(),
  {
    // Mocks are legitimately imported by the service layer and by tests.
    files: [`${renderer}/services/**`, `${renderer}/mocks/**`, '**/*.{test,ssh,ssh-win}.{ts,tsx}'],
    rules: { 'no-restricted-imports': 'off' },
  },
  {
    // The transport is the one place the oRPC client runtime is a value import (L30 §4).
    files: [`${renderer}/services/transport/**/*.{ts,tsx}`],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        rendererImportRules({ orpcClientValues: true }),
      ],
    },
  },
  {
    // L06 AC 30: the browser-only activity simulator (`app/activity`) never reaches the desktop
    // bundle; the Core's live facts replace it (`agents.live`, M3). Package R-a moved the
    // simulator into the mock Core (`services/mock-core/simulator`), so no file outside
    // `app/activity` may import it, `App.tsx` included.
    files: [`${renderer}/**/*.{ts,tsx}`],
    ignores: [
      `${renderer}/app/activity/**`,
      '**/*.test.{ts,tsx}',
      // The one place that formats, and the mock Core, which knows no person.
      `${renderer}/shared/lib/dates.ts`,
      `${renderer}/services/mock-core/**`,
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'ImportDeclaration[source.value=/^(@\\/app\\/activity|(\\.{1,2}\\/)+(.*\\/)?app\\/activity)(\\/|$)/]',
          message: 'app/activity is browser-only and never in the desktop build (L06 AC 30).',
        },
        ...ownFormats,
      ],
    },
  },
  {
    // L06 AC 30, inside `app/`: a relative `activity` folder is `app/activity`.
    files: [`${renderer}/app/**/*.{ts,tsx}`],
    ignores: [`${renderer}/app/activity/**`, '**/*.test.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'ImportDeclaration[source.value=/^(@\\/app\\/activity|(\\.{1,2}\\/)+(.*\\/)?activity)(\\/|$)/]',
          message: 'app/activity is browser-only and never in the desktop build (L06 AC 30).',
        },
        ...ownFormats,
      ],
    },
  },
);
