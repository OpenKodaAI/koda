import { globSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { main as publish } from '../../../scripts/package/publish/main';
import { main, type Outside } from '../../../scripts/release/main';
import { PackageTargetSchema } from '../../../scripts/release/names';
import * as build from './build';
import { vendor } from './carried';
import { fakeGitHub } from './github';
import type { TestKey } from './key';
import { readWorkflow, runWorkflow, type Call } from './workflow';

/** The secrets and variables of L29 §5.4. No value is real. */
export const MAC = {
  MAC_CERT_P12_BASE64: 'YSBjZXJ0aWZpY2F0ZQ==',
  MAC_CERT_PASSWORD: 'the password of the certificate',
  APPLE_API_KEY_P8: 'the key of Apple',
  APPLE_API_KEY_ID: 'the id of the key',
  APPLE_API_ISSUER: 'the issuer',
};
export const AZURE = {
  secrets: {
    AZURE_TENANT_ID: 'the tenant',
    AZURE_CLIENT_ID: 'the client',
    AZURE_CLIENT_SECRET: 'the secret of Azure',
  },
  vars: {
    AZURE_SIGNING_ENDPOINT: 'https://signing.invalid',
    AZURE_SIGNING_ACCOUNT: 'account',
    AZURE_SIGNING_PROFILE: 'profile',
    AZURE_SIGNING_PUBLISHER: 'CN=Test',
  },
};

export interface Options {
  /** A folder of the test, which removes it. */
  work: string;
  version: string;
  key: TestKey;
  now: number;
  secrets?: Record<string, string>;
  vars?: Record<string, string>;
  tag?: string;
  subjects?: string[];
  /** Rows of the matrix whose smoke run fails. */
  broken?: readonly string[];
  /** Changes what a job is about to do. */
  before?: (call: Call) => void;
  github?: ReturnType<typeof fakeGitHub>;
}
export const SUBJECTS = [
  'core/db: read a large table in parts',
  'ui: show the notices',
  'core/remote: name one address',
  'Make it start',
];

/** `release.yml` from the tag to the draft. */
export async function releaseRun(options: Options) {
  const { work, version, key, now, github = fakeGitHub() } = options;
  const checkout = mkdtempSync(join(work, 'repository-'));
  build.repository(checkout, version, key.publicKey, options.subjects ?? SUBJECTS);
  const said: string[] = [];
  const lines: string[] = [];
  const contexts = {
    secrets: {
      ...{ RELEASE_SIGNING_KEY: key.secret, RELEASE_SIGNING_PASSWORD: key.password },
      ...options.secrets,
    },
    vars: { KODA_RELEASE_PUBLIC_KEY: key.publicKey, ...options.vars },
    github: { token: 'a token', event_name: 'push' },
    inputs: {},
  };
  const results = await runWorkflow(readWorkflow('release.yml'), {
    ...{ contexts, checkout, work },
    async step(call) {
      options.before?.(call);
      lines.push(`${call.job}: ${call.line}`);
      await doStep(call, { ...options, github, said, now });
    },
  });
  const failures = globSync('failed-*', { cwd: work }).map((name) =>
    readFileSync(join(work, name), 'utf8'),
  );
  return { results, github, said, lines, failures };
}

interface Doing extends Options {
  github: ReturnType<typeof fakeGitHub>;
  said: string[];
}

export const outside = (
  call: Pick<Call, 'root' | 'env' | 'tell' | 'keep'>,
  { key, github, said, now, tag, version }: Doing,
): Outside => ({
  root: call.root,
  env: { ...call.env, GITHUB_REF_NAME: tag ?? `v${version}`, RUNNER_TEMP: call.root },
  // A step that has no key signs nothing, as with the real program.
  sign: (file, comment) => {
    if (!call.env['RELEASE_SIGNING_KEY']) throw new Error('RELEASE_SIGNING_KEY is not set');
    return key.sign(file, comment);
  },
  releases: github.releases,
  security: (args) =>
    args[0] === 'find-identity'
      ? `  1) ${'A1'.repeat(20)} "Developer ID Application: Test (TEAM)"\n`
      : '',
  now: () => now,
  tell: (to, values) => (to === 'GITHUB_ENV' ? call.keep(values) : call.tell(values)),
  say: (line) => said.push(line),
});

const SCRIPT =
  /^node --experimental-strip-types --no-warnings scripts\/(release|package\/publish)\/index\.ts (.+)$/;

/** Everything that `release.yml` does. A line that is not here fails, so a new one gets a test. */
async function doStep(call: Call, doing: Doing) {
  const { root, env, line } = call;
  const { version } = doing;
  const [, script, text = ''] = SCRIPT.exec(line) ?? [];
  const words = text.split(/\s+/);
  if (script === 'release') return main(words, outside(call, doing));
  if (script) return publish(words, { root, env, get: vendor, keys: join(root, 'keys') });
  const [program = '', second = '', ...rest] = line.split(/\s+/);
  if (/^(?:pnpm\/action-setup|actions\/setup-node|actions\/attest)@/.test(line)) return;
  if (/^(?:pnpm install |pnpm build(?::pwa)?$|sudo )/.test(line)) return;
  if (line === 'node node_modules/electron/install.js') return;
  if (/^pnpm perf --runner hosted-(?:mac|win)$/.test(line)) {
    mkdirSync(join(root, 'test-results/perf/now'), { recursive: true });
    writeFileSync(join(root, 'test-results/perf/now/summary.md'), line);
    return;
  }
  if (line === 'scripts/release/windows-helpers.ps1') return build.signWindowsHelpers(root);
  if (/^scripts\/release\/verify-(?:mac\.sh|windows\.ps1)$/.test(line)) return;
  if (/package:smoke --report smoke\.json$/.test(line)) {
    writeFileSync(join(root, 'smoke.json'), '{}');
    if (doing.broken?.includes(targetIn(root))) throw new Error('It does not start');
    return;
  }
  if (program === 'scripts/host-bundle/smoke.sh' || program === 'cp')
    return void build.inShell(root, program === 'cp' ? line : `test -f ${second}`);
  if (program !== 'pnpm') throw new Error(`The test does not know: ${line}`);
  if (second === 'helpers') return build.helpers(root, rest, env);
  if (second === 'bundle:host') return build.hostBundles(root, rest, version);
  if (second === 'build:relay') return build.relay(root, version);
  if (line === 'pnpm package') {
    const target = PackageTargetSchema.parse(call.matrix['target']);
    writeFileSync(join(root, 'target'), target);
    return build.packaged(root, target, version, env);
  }
  throw new Error(`The test does not know: ${line}`);
}
const targetIn = (root: string) => readFileSync(join(root, 'target'), 'utf8');
