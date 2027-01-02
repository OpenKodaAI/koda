import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import * as z from 'zod';

/**
 * One vendor CLI of L05 §5.3: what the real programs printed on 2027-01-02, without an account
 * and then with a fake model behind them (`docs/research/runtimes/vendor-clis.md`).
 */
interface Vendor {
  version: string;
  acp: string[];
  login: string[];
  signedOut: string;
  authMethods: object[];
  session: object;
  /** Messages that come before the answer to `session/new`. */
  first?: object[];
  /** A variable without which the program would not ask before it acts. */
  variable?: string;
}
const select = (id: string, category: string | null, currentValue: string, options: object[]) => ({
  id,
  name: id,
  type: 'select',
  ...(category ? { category } : {}),
  currentValue,
  options,
});
const values = (...names: string[]) => names.map((value) => ({ value, name: value }));

const VENDORS: Record<string, Vendor> = {
  antigravity: {
    version: '1.6.2',
    acp: ['acp'],
    login: ['login'],
    signedOut: 'Authentication required',
    authMethods: [
      { id: 'oauth-personal', name: 'Log in with Google' },
      { id: 'gemini-api-key', name: 'Use Gemini API key' },
      { id: 'terminal-login', name: 'Login with Google', type: 'terminal', args: ['--login'] },
    ],
    session: {
      configOptions: [
        select('model', 'model', 'gemini-4-carbon', [
          { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
          { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
        ]),
        select('effort', 'thought_level', 'medium', values('low', 'medium', 'high', 'xhigh')),
        select('mode', 'mode', 'default', values('default', 'accept-edits', 'auto', 'plan')),
      ],
    },
  },
  grok: {
    version: 'grok 1.0.122 (6601fc1d2a9d)',
    acp: ['agent', 'stdio'],
    login: ['login'],
    signedOut: 'Authentication required',
    authMethods: [
      { id: 'xai.api_key', name: 'xAI API key' },
      { id: 'grok.com', name: 'Grok' },
    ],
    first: [{ method: '_x.ai/session/setup', params: { step: 'start' } }],
    session: {
      configOptions: [select('model', 'model', 'grok-build', values('grok-build', 'grok-4.5'))],
    },
  },
  vibe: {
    version: 'vibe-acp 3.2.10',
    acp: [],
    login: ['--setup'],
    signedOut: 'Sign in to Mistral to continue.',
    authMethods: [{ id: 'browser-auth', name: 'Sign in through Mistral AI Studio' }],
    first: [
      {
        method: 'session/update',
        params: {
          sessionId: 'sid',
          update: { sessionUpdate: 'available_commands_update', availableCommands: [] },
        },
      },
    ],
    session: {
      configOptions: [
        select('mode', 'mode', 'accept-edits', values('ask', 'accept-edits', 'auto-approve')),
        select('model', 'model', 'devstral-3', values('devstral-3', 'devstral-small')),
        select('thinking', 'thought_level', 'medium', values('low', 'medium', 'high')),
      ],
    },
  },
  kimi: {
    version: '2.9.1',
    acp: ['acp'],
    login: ['login'],
    signedOut: 'Authentication required',
    authMethods: [
      {
        id: 'login',
        type: 'terminal',
        name: 'Login with Kimi account',
        args: ['--login'],
        env: {},
      },
    ],
    session: {
      configOptions: [
        select('model', 'model', 'kimi-code/k3', [
          { value: 'kimi-code/k3', name: 'K3' },
          { value: 'kimi-code/k3-fast', name: 'K3 Fast' },
        ]),
        select('thinking', 'thought_level', 'on', values('off', 'on')),
        select('mode', 'mode', 'default', values('default', 'plan', 'auto', 'yolo')),
      ],
    },
  },
  qwen: {
    version: '0.36.0',
    acp: ['--acp'],
    login: [],
    signedOut: 'Authentication required',
    authMethods: [
      {
        id: 'openai',
        name: 'Connect a Provider',
        type: 'terminal',
        args: ['--no-acp', '--no-experimental-acp'],
        env: { QWEN_ACP_TERMINAL_AUTH: '1' },
      },
    ],
    session: {
      configOptions: [
        select('mode', 'mode', 'auto', values('plan', 'default', 'auto-edit', 'auto', 'yolo')),
        select('model', 'model', 'qwen3-coder-plus(openai)', [
          { value: 'qwen3-coder-plus(openai)', name: 'Qwen3 Coder Plus' },
          { value: '$runtime|openai|qwen3-coder-plus(openai)', name: '[Runtime] Qwen3 Coder Plus' },
        ]),
        select('workflow_mode', null, 'off', values('off', 'on')),
      ],
    },
  },
  minimax: {
    version: '0.9.4',
    acp: ['acp', '--no-ptc'],
    login: ['login'],
    signedOut: 'Authentication required: Run `mcode login` and try again.',
    authMethods: [],
    session: {
      modes: {
        currentModeId: 'default',
        availableModes: [
          { id: 'default', name: 'Default' },
          { id: 'plan', name: 'Plan' },
        ],
      },
      configOptions: [
        select(
          'permissionMode',
          '_permission',
          'auto',
          values('default', 'auto', 'bypassPermissions'),
        ),
        select('model', 'model', 'minimax/MiniMax-M4', [
          { value: 'minimax/MiniMax-M4', name: 'MiniMax-M4' },
          { value: 'minimax/MiniMax-M3#thinking', name: 'MiniMax-M3 (thinking)' },
        ]),
      ],
    },
  },
  opencode: {
    version: 'opencode v2.7.0',
    acp: ['acp'],
    login: ['auth', 'login'],
    signedOut: 'Authentication required',
    authMethods: [{ id: 'opencode-login', name: 'Login with opencode' }],
    variable: 'OPENCODE_CONFIG_CONTENT',
    session: {
      configOptions: [
        select('model', 'model', 'opencode/big-pickle', [
          { value: 'opencode/big-pickle', name: 'OpenCode Zen/Big Pickle' },
        ]),
        select('effort', 'thought_level', 'default', values('default', 'low', 'medium', 'high')),
        select('mode', 'mode', 'build', values('build', 'plan')),
      ],
    },
  },
};

const [name = '', ...args] = process.argv.slice(2);
const vendor = VENDORS[name];
if (!vendor) throw new Error('No vendor ' + name);
const marker = join(z.string().parse(process.env.HOME), name + '-signed-in');
const same = (expected: string[]) => JSON.stringify(args) === JSON.stringify(expected);

const print = (line: string) => process.stdout.write(line + '\n');

if (same(['--version'])) print(vendor.version);
else if (same(vendor.login)) writeFileSync(marker, '');
// Vibe starts its protocol without an argument, and signs in with one.
else if (same(vendor.acp)) await serve(vendor);
else process.exit(2);

async function serve({ authMethods, signedOut, session, first = [], variable }: Vendor) {
  if (variable) z.record(z.string(), z.json()).parse(JSON.parse(process.env[variable] ?? ''));
  const request = z.object({ id: z.int(), method: z.string() });
  const say = (frame: object) => print(JSON.stringify({ jsonrpc: '2.0', ...frame }));
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method } = request.parse(JSON.parse(line));
    if (method === 'initialize')
      say({
        id,
        result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods },
      });
    else if (method !== 'session/new') process.exit(3);
    else if (!existsSync(marker)) say({ id, error: { code: -32000, message: signedOut } });
    else {
      first.forEach(say);
      say({ id, result: { sessionId: 'sid', ...session } });
    }
  }
}
