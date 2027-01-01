import { readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { PermissionMode } from '@koda/contracts/entities/common';
import { hasPlacedChromium } from '../../../../test/fixtures/chromium';
import { siteProcess } from '../../../../test/fixtures/local-sites';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { POLL, sessionCores, type SessionCore } from './m9-session-fixture';
import { agentOf, allowed, calls, ended, useChromium } from './m9-tools-fixture';

/** The whole path in a composed Core: the model, L09, the person, Koda's browser and a local site. */
const { sessionCore, close } = sessionCores(() => startFakeProviderServer([...defaultRoutes]));
afterAll(close);

/** Every table, the log and every blob, as text. */
function everything(t: SessionCore): string {
  const { conn } = t.core.db;
  const tables = conn
    .prepare<[], string>(
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND sql NOT LIKE '%VIRTUAL%'",
    )
    .pluck()
    .all();
  const rows = tables.map((name) => JSON.stringify(conn.prepare(`SELECT * FROM "${name}"`).all()));
  const files = readdirSync(t.dataDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.parentPath.includes('browser-profiles'))
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'latin1'));
  return [...rows, ...files, JSON.stringify(t.sink.records)].join('\n');
}

const sessionOf = (t: SessionCore, runId: string) =>
  t.row<{ id: string }>('SELECT session_id AS id FROM runs WHERE id = ?', runId)?.id;

async function world(
  pages: Parameters<typeof siteProcess>[0],
  mode?: PermissionMode,
  profileName?: string,
  profile?: 'shared',
) {
  const t = await sessionCore({ screen: false });
  await useChromium(t);
  const shop = await siteProcess(pages);
  const named = profileName
    ? (await t.client.browser.profiles.create({ name: profileName })).value.id
    : undefined;
  const agent = await agentOf(t, mode, named ?? profile);
  await t.client.guardrails.createRule({
    rule: { effect: 'allow', matcher: { kind: 'host', host: '127.0.0.1' } },
  });
  const answer = async (value: 'allow-once' | 'allow-session' | 'deny') => {
    const question = await t.question();
    await t.client.approvals.answer({
      approvalId: question.id,
      answer: value,
      clickAt: t.clock.now(),
    });
    return question;
  };
  return { t, shop, agent, answer };
}

describe.skipIf(!hasPlacedChromium)(
  'the tools of a page in the composed Core',
  { timeout: 60_000 },
  () => {
    it('L23 AC 10: "Place order" asks the person, and the answer clicks that button', async () => {
      const { t, shop, agent, answer } = await world({
        '/': `<button onclick="location='/bought'">Place order</button>`,
        '/bought': '<h1>Thank you</h1>',
      });
      const runId = await agent.run([
        { name: 'browser_open', args: { url: `${shop.url}/` } },
        { name: 'browser_click', args: { ref: 's1e2' } },
        { name: 'browser_snapshot', args: {} },
      ]);
      const question = await t.question();
      expect(await shop.seen()).toEqual(['GET /']);
      expect(question).toMatchObject({
        toolName: 'browser_click',
        classes: ['spend', 'computer'],
        target: `"Place order" (button) · ${shop.url.slice(7)}`,
        options: ['allow-once', 'deny'],
        alwaysOffered: false,
      });
      await answer('allow-once');
      expect(await ended(t, runId)).toBe('completed');
      expect(await shop.seen()).toEqual(['GET /', 'GET /bought']);
      expect(await agent.sent()).toContain('Thank you');
    });

    it('L23 AC 10: full access does not buy without a question, and a refusal clicks nothing', async () => {
      const { t, shop, agent, answer } = await world(
        { '/': `<button onclick="location='/bought'">Comprar agora</button>` },
        'full-access',
      );
      const runId = await agent.run([
        { name: 'browser_open', args: { url: `${shop.url}/` } },
        { name: 'browser_click', args: { ref: 's1e2' } },
      ]);
      expect((await answer('deny')).classes).toContain('spend');
      await ended(t, runId);
      expect(await shop.seen()).toEqual(['GET /']);
      expect(calls(t, runId).at(-1)).toMatchObject({
        tool_name: 'browser_click',
        status: 'denied',
      });
      // The session log keeps what the person refused (L23 §2.3).
      const [session] = (
        await t.client.computer.sessions.list({ conversationId: agent.conversationId })
      ).items;
      expect(session?.endReason).toBe('completed');
      const log = t.row<{ payload: string }>(
        `SELECT payload FROM session_events WHERE type = 'computer.action' AND payload LIKE '%"pointer"%'`,
      );
      expect(log?.payload).toContain('denied');
    });

    it('L23 §5.5: "Allow for this session" covers the site for this session, and not the next one', async () => {
      const { t, shop, agent, answer } = await world({
        '/': `<button onclick="fetch('/a')">Next</button><button onclick="fetch('/b')">Back</button><button>Delete</button>`,
      });
      const click = (ref: string) => ({ name: 'browser_click', args: { ref } });
      const open = { name: 'browser_open', args: { url: `${shop.url}/` } };
      const runId = await agent.run([open, click('s1e2'), click('s1e3'), click('s1e4')]);
      const first = await answer('allow-session');
      expect(first.options).toEqual(['allow-once', 'allow-session', 'deny']);
      // The second click asks nobody. The third one says "Delete", and no session answer covers that.
      const third = await answer('deny');
      expect(third).toMatchObject({ target: expect.stringContaining('Delete') as string });
      expect(third.options).toEqual(['allow-once', 'deny']);
      await ended(t, runId);
      expect(await shop.seen()).toEqual(expect.arrayContaining(['GET /a', 'GET /b']));
      // The grant lived with the session and no rule remembers it.
      expect(
        t.row<{ n: number }>("SELECT count(*) AS n FROM guardrail_rules WHERE effect = 'allow'")?.n,
      ).toBe(1);
      const next = await agent.run([open, click('s2e2')]);
      // This conversation read a page of an earlier session, so each action asks for itself now.
      expect((await answer('deny')).options).toEqual(['allow-once', 'deny']);
      await ended(t, next);
    });

    it('L23 AC 8: a canary of the vault is in no table, log, event, blob or request', async () => {
      const { t, shop, agent, answer } = await world({
        '/': `<form><input aria-label=User><input aria-label=Password type=password></form><p id=o></p>
        <script>addEventListener('input', () => { document.querySelector('#o').textContent =
        [...document.querySelectorAll('input')].map((i) => i.value).join(' ') })</script>`,
      });
      const canary = { username: 'canary-user-77', password: 'canary-pass-77' };
      const { value: secret } = await t.client.secrets.set({
        kind: 'login',
        label: 'Shop',
        value: JSON.stringify(canary),
        allowedOrigins: [shop.url],
      });
      const fill = (ref: string, field: string) => ({
        name: 'browser_fill_secret',
        args: { ref, field, secret_ref: secret.ref },
      });
      const runId = await agent.run([
        { name: 'browser_open', args: { url: `${shop.url}/` } },
        fill('s1e3', 'username'),
        fill('s1e4', 'password'),
        { name: 'browser_snapshot', args: {} },
        { name: 'browser_extract', args: {} },
        { name: 'browser_screenshot', args: {} },
        { name: 'browser_press', args: { keys: 'Control+C' } },
      ]);
      for (const part of ['username', 'password']) {
        const question = await answer('allow-once');
        expect(question.options).toEqual(['allow-once', 'deny']);
        expect(question.target).toContain(`Shop: ${part}`);
      }
      await ended(t, runId);
      expect(calls(t, runId).map(({ status, error_code: code }) => code ?? status)).toEqual([
        ...Array.from({ length: 6 }, () => 'done'),
        'browser.filled_page_copy',
      ]);
      const sent = await agent.sent();
      expect(sent).toContain('[filled:username] [filled:password]');
      expect(sent).not.toMatch(/canary-(?:user|pass)-77/);
      expect(everything(t)).not.toMatch(/canary-(?:user|pass)-77/);
    });

    it('L23 AC 35: a download is an artifact of its run, tainted, and never over another file', async () => {
      const { t, shop, agent } = await world(
        {
          '/': '<a href="/f">Get</a><a href="/zip">Zip</a><script>location.hash || setTimeout(() => (location = "/f"), 50)</script>',
          '/f': { file: '../../CON.txt', text: 'the web says' },
          '/zip': { file: 'x.zip', text: 'PK' },
        },
        'auto-edit',
      );
      const get = (ref: string) => ({ name: 'browser_download', args: { ref } });
      const open = { name: 'browser_open', args: { url: `${shop.url}/#x` } };
      const runId = await agent.run([open, get('s1e2'), get('s1e2'), get('s1e3')]);
      // The page chose these addresses, so each of them is a question like one of browser_open.
      expect(await t.question()).toMatchObject({
        toolName: 'browser_download',
        options: ['allow-once', 'deny'],
      });
      expect(await allowed(t, runId)).toBe(3);
      expect(calls(t, runId).map(({ error_code: code }) => code)).toEqual([
        null,
        null,
        null,
        'browser.download_failed',
      ]);
      const root = agent.agent.storage.outputDir;
      const { items } = await t.client.artifacts.list({ agentId: agent.agent.id, limit: 20 });
      expect(items).toHaveLength(2);
      const names = readdirSync(join(root, 'downloads')).sort();
      expect(names).toHaveLength(2);
      for (const name of names) {
        expect(name).toMatch(/^_\.\._CON(?: \(2\))?\.txt$/);
        expect(readFileSync(join(root, 'downloads', name), 'utf8')).toBe('the web says');
      }
      expect(t.row<{ n: number }>('SELECT count(*) AS n FROM tainted_files')?.n).toBe(2);

      // The run of somebody outside has a folder of its own.
      const theirs = await agent.run([open, get('s2e2')], 'again');
      t.core.db.write((tx) =>
        tx.conn.prepare("UPDATE runs SET instruction_source = 'external' WHERE id = ?").run(theirs),
      );
      await allowed(t, theirs);
      expect(readdirSync(join(root, 'external', agent.conversationId, 'downloads'))).toHaveLength(
        1,
      );
    });

    it('L23 AC 33, 35: two agents of the shared profile share its cookies and not their files', async () => {
      const {
        t,
        shop,
        agent: first,
      } = await world(
        {
          '/': `<a href="/f">Get</a><p id=c></p><script>document.querySelector('#c').textContent =
          'cookie: ' + (document.cookie || 'none'); document.cookie = 'who=first; max-age=9999'</script>`,
          '/f': { file: 'same.txt', text: 'the web says' },
        },
        'auto-edit',
        undefined,
        'shared',
      );
      const second = await agentOf(t, 'auto-edit', 'shared');
      const own = await agentOf(t, 'auto-edit');
      const open = { name: 'browser_open', args: { url: `${shop.url}/` } };
      const get = (ref: string) => ({ name: 'browser_download', args: { ref } });
      const earlier = await first.run([open, get('s1e2')]);
      await allowed(t, earlier);
      await allowed(t, await second.run([open, get('s2e2')]));
      const wrong = { ...open, args: { ...open.args, profile: 'shared' } };
      const runId = await own.run([wrong, open]);
      await ended(t, runId);
      expect(calls(t, runId).map(({ error_code: code }) => code)).toEqual([
        'tool.invalid_input',
        null,
      ]);
      expect(await second.sent()).toContain('cookie: who=first');
      expect(await own.sent()).toContain('cookie: none');
      for (const { agent } of [first, second])
        expect(readdirSync(join(agent.storage.outputDir, 'downloads'))).toEqual(['same.txt']);

      // A later session that reads the file is tainted by it.
      await t.client.sessions.clear({ conversationId: first.conversationId });
      const path = join(first.agent.storage.outputDir, 'downloads/same.txt');
      const reader = await first.run([{ name: 'read_file', args: { path } }], 'read it');
      await ended(t, reader);
      expect(calls(t, reader)).toMatchObject([{ status: 'done' }]);
      expect(sessionOf(t, reader)).not.toBe(sessionOf(t, earlier));
      expect(
        t.row(
          'SELECT state FROM session_taint WHERE session_id = (SELECT session_id FROM runs WHERE id = ?)',
          reader,
        ),
      ).toMatchObject({ state: 'tainted' });
    });

    it('L23 AC 40: an upload asks each time, and a link out of the workspace is not followed', async () => {
      const { t, shop, agent, answer } = await world(
        {
          '/': `<a href="/f">Get</a><input type=file aria-label=File onchange="this.files[0].text().then((x)=>fetch('/got-'+x))">`,
          '/f': { file: 'mine.txt', text: 'content' },
        },
        'full-access',
      );
      const open = { name: 'browser_open', args: { url: `${shop.url}/` } };
      await allowed(
        t,
        await agent.run([open, { name: 'browser_download', args: { ref: 's1e2' } }]),
      );
      const { items } = await t.client.artifacts.list({ agentId: agent.agent.id, limit: 5 });
      const artifactId = items[0]?.id;
      if (!artifactId) throw new Error('no artifact');
      await t.client.sessions.clear({ conversationId: agent.conversationId });
      const upload = (ref: string) => ({ name: 'browser_upload', args: { ref, artifactId } });
      const runId = await agent.run([open, upload('s2e3'), upload('s2e3')], 'send it');
      const question = await t.question();
      expect(question).toMatchObject({
        toolName: 'browser_upload',
        options: ['allow-once', 'deny'],
      });
      await expect(
        t.client.approvals.answer({
          approvalId: question.id,
          answer: 'allow-session',
          clickAt: t.clock.now(),
        }),
      ).rejects.toMatchObject({ code: 'approval.invalid_answer' });
      await answer('allow-once');
      const next = await answer('deny');
      expect(next.options).toEqual(['allow-once', 'deny']);
      await ended(t, runId);
      expect((await shop.seen()).filter((line) => line.includes('got-'))).toEqual([
        'GET /got-content',
      ]);

      const file = join(agent.agent.storage.outputDir, 'downloads/mine.txt');
      const outside = join(t.dataDir, 'outside.txt');
      writeFileSync(outside, 'content');
      rmSync(file);
      symlinkSync(outside, file);
      const linked = await agent.run([open, upload('s3e3')], 'again');
      await allowed(t, linked);
      expect(calls(t, linked).at(-1)).toMatchObject({
        status: 'failed',
        // What a workspace says to a link in the place of a file.
        error_code: 'guardrail.scope_race',
      });
      expect((await shop.seen()).filter((line) => line.includes('got-'))).toHaveLength(1);
    });

    it('L23 AC 9, 37: the person sees and uses the page, and the run goes on as they left it', async () => {
      const { t, shop, agent } = await world({
        '/': `<style>*{margin:0}button{width:300px;height:200px}</style><button onclick="document.cookie='human=1';document.body.innerHTML='<h1>Welcome</h1><input type=password>';const i=document.querySelector('input');i.oninput=()=>document.querySelector('h1').textContent='Welcome '+i.value.length;i.focus()">Robot?</button>`,
      });
      const runId = await agent.run([
        { name: 'browser_open', args: { url: `${shop.url}/` } },
        { name: 'browser_take_over', args: { kind: 'captcha', reason: 'Solve the puzzle' } },
      ]);
      const live = await t.drive(
        vi.waitFor(() => {
          const found = t.computer.sessions
            .live({ runId })
            .find(({ state }) => state === 'taken_over');
          if (!found) throw new Error('not yet');
          return found;
        }, POLL),
      );
      expect(t.status(runId)?.status).toBe('waiting_input');
      const id = live.id;
      // No tool acts meanwhile.
      const act = {
        class: 'observe' as const,
        name: 'snapshot',
        params: {},
        run: () => Promise.resolve(1),
      };
      await expect(t.computer.sessions.act(id, act)).rejects.toMatchObject({
        code: 'computer.taken_over',
      });

      const stop = new AbortController();
      const view = await t.client.computer.takeover.view(
        { computerSessionId: id },
        { signal: stop.signal },
      );
      const second = await t
        .as('local-desktop', 'second')
        .computer.takeover.view({ computerSessionId: id }, { signal: stop.signal });
      const item = async (stream: typeof view) => {
        // A loop would close the stream at its end.
        for (;;) {
          const next = (await stream[Symbol.asyncIterator]().next()) as {
            value?: { type: string; items?: { jpeg: string | null }[] };
          };
          if (next.value?.type !== 'heartbeat') return next.value?.items?.[0];
        }
      };
      // The live view has no picture while the person has the page (AC 37).
      const watched: unknown[] = [];
      const watching = (async () => {
        const live = await t.client.computer.live(
          { computerSessionId: id },
          { signal: stop.signal },
        );
        for await (const next of live) if (next.type === 'items') watched.push(next);
      })().catch(() => undefined);
      const first = await t.drive(item(view));
      expect(first?.jpeg).toMatch(/^\/9j\//);
      // One client sees the page (R4452).
      expect(await t.drive(item(second))).toMatchObject({ jpeg: null });
      const mouse = (type: 'down' | 'up', inputId: string) => ({
        computerSessionId: id,
        inputId,
        event: {
          kind: 'mouse' as const,
          type,
          x: 100,
          y: 100,
          button: 'left' as const,
          clickCount: 1,
          modifiers: [],
        },
      });
      await expect(
        t.as('local-desktop', 'second').computer.takeover.input(mouse('down', 'input-0000')),
      ).rejects.toMatchObject({ code: 'computer.not_taken_over' });
      await expect(
        t
          .as('device:dev_01JM0CK0000000000000000001')
          .computer.takeover.input(mouse('down', 'input-0000')),
      ).rejects.toMatchObject({ code: 'rpc.forbidden' });
      await t.client.computer.takeover.input(mouse('down', 'input-0001'));
      await t.client.computer.takeover.input(mouse('up', 'input-0002'));
      await t.client.computer.takeover.input({
        computerSessionId: id,
        inputId: 'input-0003',
        event: { kind: 'text', text: 'typed-by-the-person' },
      });
      expect(watched).toEqual([]);
      await t.client.computer.takeover.done({ computerSessionId: id });
      expect(await ended(t, runId)).toBe('completed');
      stop.abort();
      await watching;
      const sent = await agent.sent();
      expect(sent).toContain('The person is done after');
      expect(sent).toContain('Welcome 19');
      // The page was not loaded again, and nothing of what the person did is stored.
      expect((await shop.seen()).filter((line) => line === 'GET /')).toHaveLength(1);
      const kept = everything(t);
      expect(kept).not.toContain('typed-by-the-person');
      expect(kept).not.toContain(first?.jpeg?.slice(0, 200) ?? 'none');
    });

    it('L08 AC 30: a page may be opened in plan mode and its text taints the session', async () => {
      const { t, shop, agent } = await world({ '/': '<h1>Hi</h1><button>Next</button>' }, 'plan');
      const runId = await agent.run([
        { name: 'browser_open', args: { url: `${shop.url}/` } },
        { name: 'browser_click', args: { ref: 's1e3' } },
      ]);
      await ended(t, runId);
      expect(calls(t, runId)).toMatchObject([{ status: 'done' }, { status: 'denied' }]);
      const session = t.row<object>(
        'SELECT * FROM session_taint WHERE session_id = (SELECT session_id FROM runs WHERE id = ?)',
        runId,
      );
      expect(session).toMatchObject({ state: 'tainted' });
      expect(JSON.stringify(session)).toContain('computer:cus_');
    });

    it('L23 AC 40: a profile in use is neither deleted nor cleared', async () => {
      const { t, shop, agent } = await world({ '/': '<button>Pay</button>' }, 'ask', 'Shop');
      const runId = await agent.run([
        { name: 'browser_open', args: { url: `${shop.url}/` } },
        { name: 'browser_click', args: { ref: 's1e2' } },
      ]);
      await t.question();
      const [profile] = (await t.client.browser.profiles.list({})).filter(({ inUse }) => inUse);
      if (!profile) throw new Error('no profile');
      const code = { code: 'browser.profile_in_use' };
      await expect(t.client.browser.profiles.clearData({ id: profile.id })).rejects.toMatchObject(
        code,
      );
      await expect(t.client.browser.profiles.delete({ id: profile.id })).rejects.toMatchObject(
        code,
      );
      await t.client.runs.stop({ runId });
      await ended(t, runId);
    });
  },
);
