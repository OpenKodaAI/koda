import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it, vi } from 'vitest';

/**
 * The import rules of `eslint.config.js` (L30 §5.12, §10 #21): each case lints a snippet as if it
 * were a file at `path` and reads the rules that fired. The files need not exist.
 */
const ROOT = resolve(import.meta.dirname, '../..');
const eslint = new ESLint({ cwd: ROOT });

// Each case runs ESLint with the full config (type-aware parsing of the snippet): seconds of work
// when other suites share the machine. The rules asserted are unchanged; only the time allowed is.
vi.setConfig({ testTimeout: 60_000 });

const RESTRICTED = [
  'no-restricted-imports',
  'no-restricted-syntax',
  '@typescript-eslint/no-restricted-imports',
  'boundaries/dependencies',
];

async function rulesFired(path: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(`${code}\n`, { filePath: resolve(ROOT, path) });
  const messages = result?.messages ?? [];
  const fatal = messages.find((message) => message.fatal);
  if (fatal) throw new Error(`${path}: ${fatal.message}`);
  return messages
    .map((message) => message.ruleId ?? '')
    .filter((rule) => RESTRICTED.includes(rule));
}

/** The Zod-free contract modules the renderer may import as values (eslint.config.js). */
const VALUE_IMPORTS = [
  'ids',
  'meta',
  'context-data-meta',
  'connection-meta',
  'code-meta',
  'errors',
  'topics',
  'version',
  'desktop-ipc',
  'legacy-settings',
  'shortcuts',
  'lib/fuzzy',
  'lib/git-profiles',
  'lib/attachment-input',
  'lib/form-answer',
  'lib/usage-cost',
  'integration-summary',
  'mcp-settings',
  'security/credential-check',
  'security/ip',
  'security/media-host',
  'security/deep-link',
  'security/frame-csp',
  'providers/brands',
];

const FEATURE = 'src/renderer/src/features/agents/lint-fixture.ts';
const DATA = 'src/renderer/src/services/data/lint-fixture.ts';
const TRANSPORT = 'src/renderer/src/services/transport/lint-fixture.ts';

describe('renderer import rules (L30 §5.12)', () => {
  it('L30 AC 21: a renderer value import from @koda/contracts/rpc fails; a type import passes', async () => {
    expect(
      await rulesFired(DATA, "import { contract } from '@koda/contracts/rpc';\nvoid contract;"),
    ).not.toEqual([]);
    expect(
      await rulesFired(
        DATA,
        "import type { KodaClient } from '@koda/contracts/rpc';\nexport type C = KodaClient;",
      ),
    ).toEqual([]);
  });

  it('L30 AC 21: any renderer import of zod fails, type-only included', async () => {
    expect(await rulesFired(DATA, "import * as z from 'zod';\nvoid z;")).not.toEqual([]);
    expect(
      await rulesFired(DATA, "import type { ZodType } from 'zod';\nexport type Z = ZodType;"),
    ).not.toEqual([]);
  });

  it('only the listed contract files are value imports', async () => {
    for (const name of VALUE_IMPORTS) {
      expect(
        await rulesFired(DATA, `import * as m from '@koda/contracts/${name}';\nvoid m;`),
        name,
      ).toEqual([]);
    }
    for (const name of [
      '',
      '/settings',
      '/entities/agent',
      '/schemas/common',
      '/procedure-meta',
      '/schemas/ids',
      '/schemas/id-schema',
    ]) {
      expect(
        await rulesFired(DATA, `import * as m from '@koda/contracts${name}';\nvoid m;`),
        name,
      ).not.toEqual([]);
    }
  });

  it('no value-import contract module imports zod or oRPC as a value', () => {
    for (const name of VALUE_IMPORTS) {
      const source = readFileSync(resolve(ROOT, `src/contracts/${name}.ts`), 'utf8');
      const runtime = source
        .split('\n')
        .filter((line) => /^import (?!type ).* from '(zod|@orpc\/[^']+)'/.test(line));
      expect(runtime, name).toEqual([]);
    }
  });

  it('the @orpc/client runtime is a value import only under services/transport', async () => {
    const code = "import { createORPCClient } from '@orpc/client';\nvoid createORPCClient;";
    expect(await rulesFired(TRANSPORT, code)).toEqual([]);
    expect(await rulesFired(DATA, code)).not.toEqual([]);
    expect(await rulesFired(FEATURE, code)).not.toEqual([]);
    expect(
      await rulesFired(
        DATA,
        "import type { ClientLink } from '@orpc/client';\nexport type L = ClientLink<never>;",
      ),
    ).toEqual([]);
  });

  it('the mock Core is imported only from services/, tests included', async () => {
    const code = "import { createMockCore } from '@/services/mock-core';\nvoid createMockCore;";
    expect(await rulesFired(DATA, code)).toEqual([]);
    expect(await rulesFired(FEATURE, code)).not.toEqual([]);
    expect(
      await rulesFired('src/renderer/src/features/agents/lint-fixture.test.ts', code),
    ).not.toEqual([]);
    expect(await rulesFired('src/renderer/src/app/lint-fixture.ts', code)).not.toEqual([]);
    expect(await rulesFired('src/renderer/src/shared/lint-fixture.ts', code)).not.toEqual([]);
  });
});

describe('M3 renderer rules', () => {
  it('L06 AC 30: app/activity is not imported outside itself, App.tsx included', async () => {
    const code =
      "import { ActivitySimulator } from '@/app/activity/ActivitySimulator';\nvoid ActivitySimulator;";
    expect(await rulesFired(FEATURE, code)).toContain('no-restricted-syntax');
    expect(
      await rulesFired(
        'src/renderer/src/app/shell/lint-fixture.ts',
        "import { x } from '../activity/activity-engine';\nvoid x;",
      ),
    ).toContain('no-restricted-syntax');
    expect(
      await rulesFired(
        'src/renderer/src/app/activity/lint-fixture.ts',
        "import { x } from './activity-engine';\nvoid x;",
      ),
    ).toEqual([]);
    expect(
      await rulesFired(
        'src/renderer/src/app/App.tsx',
        "import { ActivitySimulator } from './activity/ActivitySimulator';\nvoid ActivitySimulator;",
      ),
    ).toContain('no-restricted-syntax');
    expect(
      await rulesFired(
        'src/renderer/src/features/chat/lint-fixture.ts',
        "import { x } from '../../app/activity/activity-engine';\nvoid x;",
      ),
    ).toContain('no-restricted-syntax');
    // The mock Core's own simulator (`services/mock-core/simulator/activity`) is not app/activity.
    expect(
      await rulesFired(
        'src/renderer/src/services/mock-core/simulator/lint-fixture.ts',
        "import { x } from './activity';\nvoid x;",
      ),
    ).not.toContain('no-restricted-syntax');
  });
});

describe('process-side import rules (L30 §5.12)', () => {
  it('L30 AC 21: an electron import under src/core fails', async () => {
    expect(
      await rulesFired(
        'src/core/agents/lint-fixture.ts',
        "import { app } from 'electron';\nvoid app;",
      ),
    ).not.toEqual([]);
  });

  it("L30 AC 21: a core module importing another module's internal file fails", async () => {
    const path = 'src/core/agents/lint-fixture.ts';
    expect(
      await rulesFired(
        path,
        "import { createSettings } from '../settings/service';\nvoid createSettings;",
      ),
    ).not.toEqual([]);
    expect(
      await rulesFired(path, "import { createSettings } from '../settings';\nvoid createSettings;"),
    ).toEqual([]);
  });

  it('M3: the new Core modules are bound by the same rule', async () => {
    for (const mod of [
      'runtimes',
      'tools',
      'workspace',
      'guardrails',
      'context',
      'sandbox',
      'status',
    ]) {
      const path = `src/core/${mod}/lint-fixture.ts`;
      expect(
        await rulesFired(path, "import { x } from '../engine/defaults';\nvoid x;"),
        mod,
      ).not.toEqual([]);
      expect(
        await rulesFired(path, "import type { X } from '../engine';\nexport type Y = X;"),
        mod,
      ).toEqual([]);
    }
  });

  it('M9: a browser belongs to core/computer and the pointer to the driver process', async () => {
    const browser = "import { chromium } from 'playwright-core';\nvoid chromium;";
    expect(await rulesFired('src/core/tools/lint-fixture.ts', browser)).toContain(
      'no-restricted-imports',
    );
    expect(await rulesFired('src/core/computer/browser/lint-fixture.ts', browser)).toEqual([]);
    const robot = "import robot from 'robotjs';\nvoid robot;";
    for (const path of ['src/core/computer/session/lint-fixture.ts', 'src/core/host/fixture.ts'])
      expect(await rulesFired(path, robot), path).toContain('no-restricted-imports');
    expect(await rulesFired('src/driver/lint-fixture.ts', robot)).toEqual([]);
    const core =
      "import type { InputDriver } from '../core/computer';\nexport type D = InputDriver;";
    expect(await rulesFired('src/driver/lint-fixture.ts', core)).toContain(
      'boundaries/dependencies',
    );
  });

  it('M10: a workspace package stands alone and SSH belongs to core/hosts', async () => {
    const path = 'packages/relay/src/lint-fixture.ts';
    for (const from of ['../../../src/core/kernel', '../../noise/src', '@koda/contracts/link'])
      expect(await rulesFired(path, `import { x } from '${from}';\nvoid x;`), from).toContain(
        'no-restricted-imports',
      );
    expect(await rulesFired(path, "import { a } from './protocol';\nvoid a;")).toEqual([]);
    expect(await rulesFired(path, 'void Date.now();')).toContain('no-restricted-syntax');
    const ssh = "import { Client } from 'ssh2';\nvoid Client;";
    expect(await rulesFired('src/core/workspace/lint-fixture.ts', ssh)).toContain(
      'no-restricted-imports',
    );
    expect(await rulesFired('src/core/hosts/ssh/lint-fixture.ts', ssh)).toEqual([]);
  });

  it('M7: each area of core/work is a module of its own', async () => {
    expect(
      await rulesFired(
        'src/core/api/compose/lint-fixture.ts',
        "import { createTaskBoard } from '../../work/board';\nvoid createTaskBoard;",
      ),
    ).toEqual([]);
    expect(
      await rulesFired(
        'src/core/work/automations/lint-fixture.ts',
        "import { applyChange } from '../board/change';\nvoid applyChange;",
      ),
    ).not.toEqual([]);
  });

  it('M3 §4.1 rule 1: only core/processes imports child_process', async () => {
    const code = "import { spawn } from 'node:child_process';\nvoid spawn;";
    expect(await rulesFired('src/core/tools/lint-fixture.ts', code)).toContain(
      'no-restricted-imports',
    );
    expect(await rulesFired('src/core/tools/lint-fixture.ts', code.replace('node:', ''))).toContain(
      'no-restricted-imports',
    );
    expect(await rulesFired('src/core/processes/lint-fixture.ts', code)).toEqual([]);
  });

  it('L30 AC 21: a src/contracts file importing outside contracts (other than zod, @orpc/contract) fails', async () => {
    const path = 'src/contracts/lint-fixture.ts';
    expect(await rulesFired(path, "import { ulid } from 'ulid';\nvoid ulid;")).not.toEqual([]);
    expect(
      await rulesFired(
        path,
        "import { oc } from '@orpc/contract';\nimport * as z from 'zod';\nvoid oc;\nvoid z;",
      ),
    ).toEqual([]);
  });
});
