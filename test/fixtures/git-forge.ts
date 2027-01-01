import { execFile, spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { TEST_TLS } from '../fake-provider-http';

/** A forge on this computer, over TLS, with the empty repository `org/repo.git`. It wants a token. */
export async function startForge(root: string, { username, password }: Record<string, string>) {
  await mkdir(join(root, 'org'), { recursive: true });
  const repo = join(root, 'org', 'repo.git');
  await promisify(execFile)('git', ['init', '-q', '--bare', repo]);
  const asked: (string | undefined)[] = [];
  const wanted = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
  const server = createServer({ key: TEST_TLS.key, cert: TEST_TLS.cert }, (req, res) => {
    asked.push(req.headers.authorization);
    if (req.headers.authorization !== wanted) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="forge"' });
      return void res.end();
    }
    const { pathname, search } = new URL(req.url ?? '/', 'https://forge.invalid');
    const git = spawn('git', ['http-backend'], {
      env: {
        PATH: process.env['PATH'],
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: '1',
        REMOTE_USER: 'ada',
        PATH_INFO: pathname,
        QUERY_STRING: search.slice(1),
        REQUEST_METHOD: req.method,
        CONTENT_TYPE: req.headers['content-type'] ?? '',
        HTTP_CONTENT_ENCODING: String(req.headers['content-encoding'] ?? ''),
        ...(req.headers['content-length'] ? { CONTENT_LENGTH: req.headers['content-length'] } : {}),
      },
    });
    req.pipe(git.stdin);
    const chunks: Buffer[] = [];
    git.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    git.on('close', () => {
      const all = Buffer.concat(chunks);
      const end = all.indexOf('\r\n\r\n');
      for (const line of all.subarray(0, end).toString().split('\r\n')) {
        const [name = '', value = ''] = line.split(': ');
        if (name === 'Status') res.statusCode = Number(value.slice(0, 3));
        else res.setHeader(name, value);
      }
      res.end(all.subarray(end + 4));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  const close = () => new Promise<void>((done) => void server.close(() => done()));
  return { asked, port, repo, close };
}
