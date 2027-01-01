// eslint-disable-next-line no-restricted-imports -- finds a free loopback port for the listener under test
import { createServer } from 'node:http';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, onTestFinished, vi } from 'vitest';
import type { AutomationDraft } from '@koda/contracts/entities/automations';
import type { OAuthTransport } from '../../provider-net';
import * as testing from '../testing';
import { POLL, type Desktop } from './m4-fixture';

/** The whole Core over vendors that a test writes. */

export type Vendor = (request: Request, url: URL) => Response | Promise<Response>;
export const MINUTE = 60_000;

/** `vendors` by host. Every other host is not there. */
export async function vendorDesktop(
  desktop: () => Promise<Desktop>,
  vendors: Record<string, Vendor>,
  network: object = {},
) {
  const requests: string[] = [];
  const transport: OAuthTransport = {
    checkOAuth: () => Promise.resolve(),
    async send(request) {
      const url = new URL(request.url);
      const vendor = vendors[url.host];
      requests.push(`${request.method} ${url.host}${url.pathname}`);
      return vendor ? vendor(request, url) : new Response(null, { status: 404 });
    },
  };
  const open = testing.openTestCore;
  const boot = vi.spyOn(testing, 'openTestCore').mockImplementation((config, dir, options) =>
    open(config, dir, {
      ...options,
      connections: { transport },
      ports: { ...options?.ports, network: { ...options?.ports?.network, ...network } },
    }),
  );
  onTestFinished(() => boot.mockRestore());
  const t = await desktop();
  return { t, requests };
}

export const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });

/** The address that a person set up for webhooks. Answers with the local port behind it. */
export async function hookAddress({ client: { settings } }: Desktop) {
  const port = await freePort();
  await settings.set({ key: 'automations.webhookPort', value: port });
  await settings.set({ key: 'automations.webhookBaseUrl', value: 'https://hooks.example.com' });
  return port;
}

export interface RunRow {
  id: string;
  automation_id: string;
  status: string;
  skip_reason: string | null;
  error: string | null;
  run_id: string | null;
  chain_depth: number;
  missed_count: number;
}

export interface Received {
  source: string;
  name: string;
  dedupKey: string;
  causedByRunId?: string;
  causedByAutomationId?: string;
}

/** What the tests of event triggers read and do on a desktop. */
export function eventDesk(t: Desktop) {
  const runs = (automationId?: string) =>
    t.db
      .prepare<[], RunRow>('select * from automation_runs order by rowid')
      .all()
      .filter((row) => automationId === undefined || row.automation_id === automationId);
  const received = () =>
    (
      t.db
        .prepare(
          "select payload from events where name = 'integration.event_received' order by seq",
        )
        .pluck()
        .all() as string[]
    ).map((payload) => JSON.parse(payload) as Received);
  /** The stored envelope of an event, as the triggers get it. */
  const payload = (dedupKey: string) => {
    const id = (
      t.db
        .prepare("select payload from events where name = 'integration.event_received'")
        .pluck()
        .all() as string[]
    )
      .map((text) => JSON.parse(text) as Received & { payloadBlobId: string })
      .find((event) => event.dedupKey === dedupKey)?.payloadBlobId;
    const [file] = readdirSync(dirname(t.db.name), { recursive: true, encoding: 'utf8' }).filter(
      (name) => name.endsWith(id?.slice('blb_'.length) ?? '-'),
    );
    return JSON.parse(readFileSync(join(dirname(t.db.name), file ?? ''), 'utf8')) as Record<
      string,
      unknown
    >;
  };
  return {
    runs,
    received,
    payload,
    /** Time goes on in small steps, and what follows from each of them happens. */
    async pass(ms: number, step = 10_000) {
      for (let left = ms; left > 0; left -= step) {
        t.clock.advance(Math.min(left, step));
        for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
      }
    },
    /**
     * Lets the clock run until `read` says so. A step longer than the limit of a request needs a
     * longer `interval`, or a slow machine never gets an answer in time.
     */
    until: (read: () => unknown, step = 1_000, interval = 50) =>
      expect
        .poll(
          () => {
            t.clock.advance(step);
            return read();
          },
          { ...POLL, interval },
        )
        .toBeTruthy(),
    /** The run ends. A message that follows from outside text asks first, and the person allows it. */
    ended: (id: string, index = 0, wait = 1_000) =>
      expect
        .poll(async () => {
          t.clock.advance(wait);
          for (const { id: approvalId } of (await t.client.approvals.list({})).items)
            await t.client.approvals.answer({ approvalId, answer: 'allow-once' });
          return runs(id)[index]?.status;
        }, POLL)
        .toBe('success'),
    async watch(agentId: string, draft: Partial<AutomationDraft>) {
      const { value } = await t.client.automations.create({
        name: 'Watch',
        agentId: agentId as never,
        prompt: 'Handle {{event.title}}',
        destination: { kind: 'none', label: '' },
        ...draft,
      } as AutomationDraft);
      return value.id;
    },
  };
}
