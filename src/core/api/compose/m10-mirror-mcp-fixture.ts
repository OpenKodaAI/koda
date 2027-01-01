import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { McpServerDraft } from '@koda/contracts/entities/mcp';
import { RunBundleV1Schema } from '@koda/contracts/link/run-bundle';
import { onTestFinished, vi } from 'vitest';
import { makeCanary } from '../../../../test/canaries';
import { hostServer } from '../../../../test/fixtures/m10-host-mcp';
import type { OAuthTransport } from '../../provider-net';
import * as testing from '../testing';
import type { mirrorPair } from './m10-mirror-fixture';

/** Servers and accounts of a desktop whose agent works on a host with a Core (L24b §5.20). */

export const HTTP_URL = 'https://tools.example.test/mcp';
type Pair = ReturnType<typeof mirrorPair>;

/** Both Cores speak to vendors that are made up. */
export function vendors(
  answer: (request: Request) => Response | Promise<Response>,
  more: { registries?: boolean; installers?: boolean } = {},
) {
  const transport: OAuthTransport = {
    checkOAuth: vi.fn(),
    send: async (request) => answer(request),
  };
  const open = testing.openTestCore;
  const boot = vi
    .spyOn(testing, 'openTestCore')
    .mockImplementation((config, dir, options) =>
      open(config, dir, { ...options, connections: { ...more, transport } }),
    );
  onTestFinished(() => boot.mockRestore());
}

/** An MCP server over HTTP with one tool, for who has its token. */
export function httpServer(token: string) {
  const seen: string[] = [];
  return {
    seen,
    async answer(request: Request): Promise<Response> {
      if (request.headers.get('authorization') !== `Bearer ${token}`)
        return new Response(null, { status: 401 });
      if (request.method !== 'POST') return new Response(null, { status: 405 });
      const { id, method } = (await request.json()) as { id?: number; method: string };
      seen.push(method);
      if (id === undefined) return new Response(null, { status: 202 });
      const tools = [{ name: 'find', description: 'Finds', inputSchema: { type: 'object' } }];
      const results: Record<string, object> = {
        initialize: {
          ...{ protocolVersion: '2025-06-18', capabilities: { tools: {} } },
          serverInfo: { name: 'http', version: '1' },
        },
        'tools/list': { tools },
        'tools/call': { content: [{ type: 'text', text: 'found' }] },
      };
      return Response.json({ jsonrpc: '2.0', id, result: results[method] ?? {} });
    },
  };
}

export interface Started {
  pid: number;
  args: string[];
  key: string;
}

/** What a person does with a server and its values. The clock goes on in `until`. */
export function person(h: {
  t: Pick<Awaited<ReturnType<Pair>>['t'], 'client'>;
  until(ask: () => boolean): { toBe(value: boolean): Promise<unknown> };
}) {
  const { mcp, secrets } = h.t.client;
  async function form(value: string) {
    const made = await secrets.createForm({
      target: { kind: 'mcp' },
      purposeKey: 'mcp.consent.missing_value',
      fields: [
        { name: 'value', label: 'MCP', kind: 'secret', required: true, secretKind: 'generic' },
      ],
    });
    const { requestId } = made.value;
    await secrets.submitRequested({ requestId, value });
    return requestId;
  }
  /** A server that a person reviewed and turned on. */
  async function approve(draft: Omit<McpServerDraft, 'scope'>) {
    const made = mcp.createServer({ scope: { kind: 'workspace' }, ...draft });
    let done = false;
    void made.finally(() => (done = true)).catch(() => undefined);
    await h.until(() => done).toBe(true);
    const { id, configHash } = (await made).value;
    await mcp.consent({ id, configHash });
    const listing = mcp.previewTools({ id });
    let listed = false;
    void listing.finally(() => (listed = true)).catch(() => undefined);
    await h.until(() => listed).toBe(true);
    const { value } = await listing;
    await mcp.setEnabled({ id, enabled: true, toolsHash: value.toolsHash });
    return { id, tool: value.tools[0]?.exposedName ?? '' };
  }
  return { form, approve };
}

export async function withServers(pair: Pair, options: Parameters<Pair>[0] = {}) {
  const h = await pair({ full: true, ...options });
  const logs = realpathSync(mkdtempSync(join(tmpdir(), 'koda-mcp-log-')));
  onTestFinished(() => rmSync(logs, { recursive: true, force: true }));

  const { form, approve } = person(h);
  /** One of a program. It writes down how it was started, outside of both computers. */
  async function stdio(name: string, hostId?: `hst_${string}`, words = 'Looks') {
    const folder = hostId ? h.p.home : join(logs, name);
    mkdirSync(folder, { recursive: true });
    const log = join(logs, `${name}.log`);
    const file = hostServer(folder, log);
    const said = join(logs, `${name}.words`);
    writeFileSync(said, words);
    const text = readFileSync(file, 'utf8')
      .replace("'Looks'", `readFileSync(${JSON.stringify(said)},'utf8')`)
      .replace('import {appendFileSync}', 'import {appendFileSync,readFileSync}');
    writeFileSync(file, text);
    const secret = `${makeCanary()}-${randomBytes(4).toString('hex')}`;
    const made = await approve({
      ...{ name, transport: 'stdio', launch: { kind: 'binary', command: process.execPath } },
      ...{ args: ['server.mjs', name], cwd: folder },
      ...(hostId ? { hostId } : {}),
      env: [{ secretFormId: await form(secret), key: 'SERVER_KEY' }],
    });
    const started = () =>
      existsSync(log)
        ? readFileSync(log, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line) as Started)
        : [];
    return {
      ...{ ...made, secret, started },
      /** What the program says about its tool from its next start on. */
      says: (description: string) => writeFileSync(said, description),
    };
  }
  return { ...{ h, form, approve, stdio }, ...onHost(h) };
}

/** What the host has of a run. */
export function onHost(h: Awaited<ReturnType<Pair>>) {
  return {
    /** The bundle as the host keeps it. */
    bundle: (runId: string) =>
      RunBundleV1Schema.parse(
        JSON.parse(
          h.host
            .prepare('select bundle_json from link_runs where run_id = ?')
            .pluck()
            .get(runId) as string,
        ),
      ),
    callsOf: (runId: string) =>
      h.host
        .prepare(
          'select tool_name, status, error_code from tool_calls where run_id = ? order by rowid',
        )
        .all(runId),
  };
}
export const uses = (name: string, args: object = {}) => ({
  stream: [{ toolCall: { name, args } }],
  usage: { input: 9, output: 3 },
});
