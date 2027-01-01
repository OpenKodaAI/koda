import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import WebSocket from 'ws';
import { onTestFinished, vi } from 'vitest';
import { siteProcess } from '../../../../test/fixtures/local-sites';
import { assertLedger } from '../../../../test/invariants';
import { createInProcessClient } from '../testing';
import { calls, newId, homeOf, type Pair } from './m10-home-fixture';
import { replaced, said } from './m10-mirror-fixture';
import { CHROMIUM } from '../../../../test/fixtures/chromium';
import { placeBrowser } from './m9-tools-fixture';

/** Sign-ins of the desktop for the browser of a host (L24b §5.20, L23 §5.11). */

/** The seed of RFC 6238. A code has six digits, and the seed never leaves the desktop. */
export const SEED = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
export const LOGIN = { username: 'canary-ada-77', password: 'canary-pass-77', totpSeed: SEED };
export const NOT_THERE = { status: 'denied', code: 'computer.secret_not_on_host' };

export type Question = { id: string; tool_name: string; options: string; details: string };

export async function signIn(h: Pair, origin = 'https://shop.example', allow = true) {
  const { value } = await h.t.client.secrets.set({
    kind: 'login',
    label: 'Shop',
    value: JSON.stringify(LOGIN),
    allowedOrigins: [origin],
  });
  const id = value.ref.slice('secret://'.length) as `sec_${string}`;
  h.t.dialogs.confirmed = true;
  if (allow) await h.t.client.secrets.setAllowOnHosts({ id, allow: true });
  return { id, ref: value.ref };
}

/** What a person sees of a fill, and their answer. */
export function questionsOf(h: Pair) {
  const pending = () =>
    homeOf(h).all<Question>(
      `select id, tool_name, options, details from approvals where state = 'pending'
        order by requested_at, rowid`,
    );
  return {
    pending,
    answer: (yes: boolean) =>
      h.t.client.approvals.answer({
        approvalId: pending()[0]!.id as `apr_${string}`,
        answer: yes ? 'allow-once' : 'deny',
        clickAt: h.t.clock.now(),
      }),
  };
}

/** A run whose model is still at work, for calls that its host makes up. */
export async function asking(h: Pair, ref: string, more: object = {}) {
  await h.load([{ ...said('Slowly'), delayMs: 24 * 3_600_000 }]);
  const { runId } = await homeOf(h).starts();
  return {
    ...{ runId, rootRunId: runId, callId: newId('stp'), secretRef: ref },
    ...{ origin: 'https://shop.example', frameOrigin: 'https://shop.example' },
    ...{ fields: ['password'], ...more },
  } as never as Parameters<ReturnType<typeof homeOf>['raw']['vault']['requestFill']>[0];
}

export type Sent = { runId: string; credentials: Record<string, unknown>[] };
/** A host that takes every value, and keeps what a test wants to see. */
export function taking(h: Pair, answer: () => unknown = () => ({ ok: true })) {
  const sent: Sent[] = [];
  replaced(h, 'runs', 'credentials', (honest, input) => {
    const { credentials } = input as Sent;
    // The key of the model is no fill.
    if (credentials.every(({ kind }) => kind !== 'vault-fill')) return honest(input);
    sent.push(input as Sent);
    return answer();
  });
  return sent;
}

/** Every message of the link in both directions, as the two programs see it. */
export function wire(): () => string {
  const seen: string[] = [];
  const spy = vi.spyOn(WebSocket.prototype, 'send');
  onTestFinished(() => spy.mockRestore());
  return () => {
    for (const [data] of spy.mock.calls)
      seen.push(Buffer.isBuffer(data) ? data.toString('latin1') : String(data));
    spy.mock.calls.length = 0;
    return seen.join('\n');
  };
}

/** Every table, the log and every file of a Core, as text. */
export function everything(
  db: Pair['host'],
  folder: string,
  records: unknown,
  /** The browser itself writes here, as it does for a person. */
  skip = 'browser-profiles',
): string {
  const tables = db
    .prepare(
      "select name from sqlite_schema where type = 'table' and sql not like '%virtual%' collate nocase",
    )
    .pluck()
    .all() as string[];
  const rows = tables.map((name) => JSON.stringify(db.prepare(`select * from "${name}"`).all()));
  const files = readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.parentPath.includes(skip))
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'latin1'));
  return [...rows, ...files, JSON.stringify(records)].join('\n');
}
export const onHost = (h: Pair, skip?: string) =>
  everything(h.host, h.p.home, h.p.host.sink.records, skip);
export const atDesktop = (h: Pair) => everything(h.t.db, dirname(h.t.db.name), h.t.sink.records);

/** An agent on a host whose Core has a browser, and a shop on that computer. */
export async function browserWorld(h: Pair, pages: Parameters<typeof siteProcess>[0]) {
  const program = `#!/bin/sh\nexec '${CHROMIUM}' --no-sandbox "$@"\n`;
  placeBrowser({ dataDir: join(h.p.space, 'data') }, program);
  // The browser writes into its profile until it has ended, and the folder goes after that.
  // This end closes the database, so the ledger of the host is asked before it (L28 §5.7, I1).
  onTestFinished(async () => {
    const { core } = h.p.host;
    try {
      await assertLedger(createInProcessClient(core), core.db.conn);
    } finally {
      await core.drain('quit', 15_000);
    }
  });
  const shop = await siteProcess(pages);
  await h.t.client.guardrails.createRule({
    rule: { effect: 'allow', matcher: { kind: 'host', host: '127.0.0.1' } },
  });
  const home = homeOf(h);
  const run = async (...asked: [string, object][]) => {
    await h.load([...asked.map((one) => calls(one)), said('Done')]);
    return home.starts();
  };
  const open: [string, object] = ['browser_open', { url: `${shop.url}/` }];
  return { h, shop, run, open, home, ...questionsOf(h) };
}
