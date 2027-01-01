import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { hasPlacedChromium } from '../../../../test/fixtures/chromium';
import { siteProcess } from '../../../../test/fixtures/local-sites';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { realClock } from '../../kernel';
import { call, done, withHostAgent } from './m10-host-agent-fixture';
import { POLL, turn } from './m4-fixture';
import { statusWindow } from './m8-status-fixture';
import { installChromium } from './m9-tools-fixture';

/** A page of a host in the browser of this computer: a real Chromium over a forward (L23 §5.11). */
const agentWithHost = withHostAgent(() => startFakeProviderServer([...defaultRoutes]));

/** A site of the host. It ends with the folder of the test. */
const SERVER = `
const http = require('http'), fs = require('fs');
const [,, desktop] = process.argv;
http.createServer((question, answer) => {
  fs.appendFileSync('seen', question.url + '\\n');
  if (question.url === '/away')
    return answer.writeHead(302, { location: 'http://localhost:' + desktop + '/' }).end();
  if (question.url === '/f')
    return answer.setHeader('content-disposition', 'attachment; filename=f.txt').end('the host says');
  answer.setHeader('content-type', 'text/html');
  answer.end('<!doctype html><title>There</title><h1>served on the host</h1><a href=/f>Get</a>');
}).listen(0, '127.0.0.1', function () { fs.writeFileSync('port', String(this.address().port)); });
setInterval(() => { if (!fs.existsSync('server.cjs')) process.exit(); }, 200);
`;

describe.skipIf(!hasPlacedChromium)('a page of an SSH host', { timeout: 120_000 }, () => {
  it('L23 AC 29: opens a detected port of the host, never one of this computer, and taints a download', async () => {
    const s = await agentWithHost();
    const { t } = s;
    await installChromium({ client: t.client, dataDir: dirname(t.db.name) });
    let stop: () => void = () => undefined;
    const tick = () => {
      t.clock.advance(100);
      stop = realClock.setTimer(50, tick);
    };
    tick();
    onTestFinished(() => stop());
    // A site of this computer that nobody lent to a run on the host.
    const here = await siteProcess({ '/': 'the desktop' });

    mkdirSync(s.folder, { recursive: true });
    writeFileSync(join(s.folder, 'server.cjs'), SERVER);
    const conversation = await s.session();
    const command = `node server.cjs ${new URL(here.url).port}`;
    await t.load([turn([call('shell', { command, background: true })]), done]);
    const { runId: first } = await s.send(conversation, 'Serve');
    await s.becomes(first, { status: 'completed' });
    const written = join(s.folder, 'port');
    await expect
      .poll(() => existsSync(written) && readFileSync(written, 'utf8'), POLL)
      .toBeTruthy();
    const port = Number(readFileSync(written, 'utf8'));
    const bar = await statusWindow(t);
    await bar.shows({ ports: [expect.objectContaining({ port, hostId: s.id }) as never] });

    const open = (url: string) => turn([call('browser_open', { url })]);
    await t.load([
      open(`http://localhost:${port}/`),
      turn([call('browser_download', { ref: 's1e3' })]),
      open(`http://localhost:${port}/away`),
      open(`${here.url}/`),
      done,
    ]);
    const { runId } = await s.send(conversation, 'Look at it');
    // The first page came without a question. After it, each new address is one, that of the file
    // behind the link too (L09 §5.15, R5221).
    const asked = new Set<string>();
    await expect
      .poll(async () => {
        for (const { id, target } of (await t.client.approvals.list({ state: 'pending' })).items) {
          if (target) asked.add(target);
          const clickAt = t.clock.now();
          await t.client.approvals.answer({ approvalId: id, answer: 'allow-once', clickAt });
        }
        return s.run(runId);
      }, POLL)
      .toMatchObject({ status: 'completed' });
    expect(asked).toEqual(
      new Set([
        `"Get" (link) · localhost:${port}`,
        `http://localhost:${port}/away`,
        `${here.url}/`,
      ]),
    );
    const made = s.calls(runId) as { tool_name: string; error_code: string | null }[];
    expect(made.map(({ tool_name: name, error_code: code }) => [name, code])).toEqual([
      ['browser_open', null],
      ['browser_download', null],
      ['browser_open', 'browser.url_blocked'],
      ['browser_open', 'browser.url_blocked'],
    ]);
    expect(await s.results()).toContain('served on the host');
    expect(readFileSync(join(s.folder, 'seen'), 'utf8')).toContain('/f');
    expect(await here.seen()).toEqual([]);

    // The browser is here, and so is the file.
    const file = t.db.prepare('select path, host_id from tainted_files').get() as {
      path: string;
      host_id: string | null;
    };
    expect(file.host_id).toBeNull();
    expect(readFileSync(file.path, 'utf8')).toBe('the host says');
    expect(t.db.prepare('select host_id from computer_sessions').pluck().all()).toEqual([null]);
  });
});
