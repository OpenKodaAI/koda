#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { systemClock } from './clock';
import { createLog } from './log';
import { USAGE, parseOptions, type StartOptions } from './options';
import { startRelay, type Certificate } from './server';
import { loadShell } from './shell';

/** The program. It reads its certificate and its own files, and writes to its two outputs only. */

const say = (text: string) => void process.stderr.write(`${text}\n`);
const codeOf = (error: unknown) =>
  error instanceof Error && 'code' in error ? String(error.code) : 'unknown';

function certificateOf(tls: NonNullable<StartOptions['tls']>): Certificate {
  return { cert: readFileSync(tls.cert), key: readFileSync(tls.key) };
}

async function run(options: StartOptions): Promise<void> {
  const log = createLog(systemClock, (line) => void process.stdout.write(`${line}\n`));
  const { rooms, host, port, tls } = options;
  let certificate: Certificate | undefined;
  try {
    certificate = tls && certificateOf(tls);
  } catch (error) {
    say(`koda-relay: the certificate does not read (${codeOf(error)})`);
    process.exitCode = 1;
    return;
  }
  const shell = loadShell(fileURLToPath(new URL('./shell/', import.meta.url)));
  const relay = await startRelay({
    host,
    port,
    certificate,
    rooms,
    shell,
    clock: systemClock,
    log,
  });
  log.fact('listening', { port: relay.port, rooms: rooms.length, files: shell.files });

  process.on('SIGHUP', () => {
    if (!tls) return;
    try {
      relay.renew(certificateOf(tls));
      log.fact('certificate_reloaded');
    } catch {
      log.fact('certificate_not_reloaded');
    }
  });
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    log.fact('stopping');
    void relay.close().then(() => {
      log.flush();
      log.fact('stopped');
      process.exit(0);
    });
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

// A stack or a message could name what somebody sent. The code of the error is enough.
process.on('uncaughtException', (error) => {
  say(`koda-relay: stopped by an error (${codeOf(error)})`);
  process.exit(1);
});

const parsed = parseOptions(process.argv.slice(2));
if ('help' in parsed) process.stdout.write(USAGE);
else if ('wrong' in parsed) {
  say(`koda-relay: ${parsed.wrong}\n\n${USAGE}`);
  process.exitCode = 2;
} else {
  await run(parsed).catch((error: unknown) => {
    say(`koda-relay: does not start (${codeOf(error)})`);
    process.exit(1);
  });
}
