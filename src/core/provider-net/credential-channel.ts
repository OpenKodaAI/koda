import { createServer, type Socket } from 'node:net';
import { mkdtemp, realpath, rm, writeFile, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { KodaError, type Clock } from '../kernel';

const expired = () => new KodaError('integrations.account_expired');
const lifetimeSeconds = 120;

function socketRelay(endpoint: string) {
  const primary = '/usr/bin/nc -U "' + endpoint + '"';
  if (process.platform !== 'linux') return primary;
  // Git closes stdin before the Core finishes checking the live grant.
  const fallback = '/usr/bin/socat -t' + lifetimeSeconds + ' - "UNIX-CONNECT:' + endpoint + '"';
  return 'if [ -x /usr/bin/nc ]; then ' + primary + '; else ' + fallback + '; fi';
}

function relay(dir: string, nonce: string) {
  const preamble = '#!/bin/sh\n[ "$1" = get ] || exit 0\n';
  if (process.platform !== 'win32') {
    const endpoint = join(dir, 'request');
    return {
      endpoint,
      script: preamble + '{ /bin/cat; printf "\\n\\n"; } | ' + socketRelay(endpoint) + '\n',
    };
  }
  const name = 'koda-git-' + nonce;
  const endpoint = '\\\\.\\pipe\\' + name;
  const code = [
    "$p=[IO.Pipes.NamedPipeClientStream]::new('.','" + name + "',[IO.Pipes.PipeDirection]::InOut)",
    '$p.Connect(5000)',
    '$w=[IO.StreamWriter]::new($p,[Text.UTF8Encoding]::new($false))',
    '$w.Write([Console]::In.ReadToEnd().Replace([string][char]13, [string]::Empty)+[char]10+[char]10)',
    '$w.Flush()',
    '[Console]::Out.Write([IO.StreamReader]::new($p).ReadToEnd())',
    '$p.Dispose()',
  ].join(';');
  return {
    endpoint,
    script:
      preamble +
      'exec "$SYSTEMROOT/System32/WindowsPowerShell/v1.0/powershell.exe" -NoProfile -NonInteractive -EncodedCommand ' +
      Buffer.from(code, 'utf16le').toString('base64') +
      '\n',
  };
}
function receive(socket: Socket, respond: (request: string) => Promise<string>) {
  let bytes = '';
  socket.on('error', () => socket.destroy());
  socket.setEncoding('utf8');
  socket.on('data', function input(chunk) {
    bytes += chunk;
    if (bytes.length > 16384) {
      socket.destroy();
      return;
    }
    if (!bytes.includes('\n\n')) return;
    socket.off('data', input);
    void respond(bytes).then(
      (answer) => socket.end(answer),
      () => socket.destroy(),
    );
  });
}

async function owned(dir: string) {
  const stat = await lstat(dir);
  return (
    stat.isDirectory() &&
    (await realpath(dir)) === dir &&
    (process.platform === 'win32' || (stat.uid === process.getuid?.() && (stat.mode & 0o077) === 0))
  );
}
export async function credentialChannel(
  clock: Clock,
  signal: AbortSignal,
  nonce: string,
  answer: (request: string) => Promise<string>,
) {
  if (!/^[0-9a-f]{40}$/.test(nonce)) throw expired();
  const root = await realpath(process.platform === 'win32' ? tmpdir() : '/tmp');
  const dir = await mkdtemp(join(root, 'koda-git-'));
  const helperPath = join(dir, 'credential');
  const { endpoint, script } = relay(dir, nonce);
  const sockets = new Set<Socket>();
  let closing: Promise<void> | undefined;
  // Git closes the request stream before the account manager can finish a vault lookup.
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    receive(socket, async (request) => {
      if (closing || signal.aborted || !(await owned(dir))) return '';
      const response = await answer(request);
      return closing || signal.aborted ? '' : response;
    });
  });
  function stop() {
    for (const socket of sockets) socket.destroy();
    if (server.listening) server.close();
  }
  const cancel = clock.setTimer(lifetimeSeconds * 1000, () => {
    void dispose().catch(() => {});
  });
  function abort() {
    void dispose().catch(() => {});
  }
  function dispose() {
    signal.removeEventListener('abort', abort);
    cancel();
    stop();
    return (closing ??= rm(dir, { recursive: true, force: true }));
  }
  try {
    if (!(await owned(dir))) throw expired();
    await writeFile(helperPath, script, { flag: 'wx', mode: 0o700 });
    await new Promise<void>((resolve, reject) => {
      server.on('error', reject);
      server.listen(endpoint, resolve);
    });
    signal.throwIfAborted();
    signal.addEventListener('abort', abort, { once: true });
    return { helperPath, dispose };
  } catch {
    await dispose();
    throw expired();
  }
}
