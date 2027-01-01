import dns from 'node:dns';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import process from 'node:process';

/**
 * Loaded before the Core of these tests (`--import`). The name of the test certificate has a public
 * address, as the Core demands of a push service, and every connection to it ends on this computer.
 * Nothing else is reachable.
 */
const HOST = process.env.KODA_E2E_HOST;
const PUSH_PORT = Number(process.env.KODA_E2E_PUSH_PORT);
const PUBLIC = '93.184.216.34';

const { lookup } = dns;
dns.lookup = (name, options, callback) => {
  const done = callback ?? options;
  if (name !== HOST) return lookup(name, options, callback);
  const all = typeof options === 'object' && options?.all;
  process.nextTick(() =>
    all ? done(null, [{ address: PUBLIC, family: 4 }]) : done(null, PUBLIC, 4),
  );
};
const { lookup: promised } = dns.promises;
dns.promises.lookup = (name, options) => {
  if (name !== HOST) return promised(name, options);
  const found = { address: PUBLIC, family: 4 };
  return Promise.resolve(typeof options === 'object' && options?.all ? [found] : found);
};

const { connect } = net.Socket.prototype;
net.Socket.prototype.connect = function (...given) {
  // `net.connect` hands on a list that it made of its arguments.
  const list = Array.isArray(given[0]) ? given[0] : given;
  const [target] = list;
  if (target && typeof target === 'object' && (target.host === HOST || target.host === PUBLIC)) {
    const port = Number(target.port) === 443 ? PUSH_PORT : target.port;
    list[0] = { ...target, host: '127.0.0.1', port, lookup: undefined };
  }
  return connect.apply(this, given);
};
syncBuiltinESMExports();
