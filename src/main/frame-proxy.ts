import { frameCsp } from '@koda/contracts/security/frame-csp';

export function connectHosts(domains: readonly string[]) {
  const hosts = new Set<string>();
  for (const raw of domains) {
    const origin = URL.parse(raw);
    if (!origin || origin.port || origin.protocol !== 'https:') continue;
    if (origin.hostname === 'localhost' || origin.hostname.endsWith('.localhost')) continue;
    if (frameCsp([raw]).includes('connect-src ' + origin.origin + ';')) hosts.add(origin.hostname);
  }
  return hosts;
}

export function canConnect(raw: string, allowed: ReadonlySet<string>) {
  const url = URL.parse(raw);
  return (
    !!url &&
    url.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    !url.port &&
    allowed.has(url.hostname)
  );
}

const SINK = '127.0.0.1:9';
const PROXY = 'PROXY ' + SINK;

function script(hosts: ReadonlySet<string>) {
  const names = JSON.stringify([...hosts].sort());
  const pac =
    'function FindProxyForURL(url, host) { return ' +
    names +
    '.indexOf(host) !== -1 ? "DIRECT" : "' +
    PROXY +
    '"; }';
  return 'data:application/x-ns-proxy-autoconfig;base64,' + Buffer.from(pac).toString('base64');
}

function developmentRules(dev: URL) {
  const tls = dev.protocol === 'https:';
  if (
    (!tls && dev.protocol !== 'http:') ||
    dev.username ||
    dev.password ||
    !/^(?:[a-z0-9.-]+|\[[a-f0-9:]+\])$/i.test(dev.hostname)
  )
    throw new TypeError('Invalid development origin');
  const authority = dev.hostname + ':' + (dev.port || (tls ? '443' : '80'));
  return [dev.protocol + '//' + authority, (tls ? 'wss://' : 'ws://') + authority];
}

// Electron 45 on Linux can report DIRECT for the same URL whose renderer request
// fails with ERR_MANDATORY_PROXY_CONFIGURATION_FAILED. Never fall back to a direct session.
function configuration(
  platform: NodeJS.Platform,
  hosts: Set<string>,
  dev?: URL,
): Electron.ProxyConfig {
  if (platform !== 'linux') {
    if (dev) hosts.add(dev.hostname);
    return { mode: 'pac_script', pacScript: script(hosts) };
  }
  const rules = ['<-loopback>', ...[...hosts].sort().map((host) => 'https://' + host + ':443')];
  if (dev) rules.push(...developmentRules(dev));
  return { mode: 'fixed_servers', proxyRules: SINK, proxyBypassRules: rules.join(';') };
}

/** Serialize updates so a slow installation cannot reopen a revoked destination. */
export function frameProxy(
  install: (config: Electron.ProxyConfig) => Promise<void>,
  platform: NodeJS.Platform,
  devServerUrl?: string,
) {
  const dev = devServerUrl ? new URL(devServerUrl) : undefined;
  const registrations = new Map<number, ReadonlySet<string>>();
  let tail = Promise.resolve();
  function update() {
    const apply = async () => {
      const hosts = new Set<string>();
      for (const list of registrations.values()) for (const host of list) hosts.add(host);
      await install(configuration(platform, hosts, dev));
    };
    tail = tail.then(apply, apply);
    return tail;
  }
  return {
    start: update,
    async set(key: number, hosts: ReadonlySet<string>) {
      registrations.set(key, hosts);
      await update();
    },
    async release(key: number) {
      if (!registrations.delete(key)) return;
      // Retry from the current map, so a transient session error cannot retain an old grant.
      await update().catch(update);
    },
  };
}
