import { frameLab } from './frame-witness';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { expect, type ElectronApplication, type Frame } from '@playwright/test';
import { startTlsUpstream, TEST_TLS } from '../../test/fake-provider-http/tunnel';

export async function startFrameNetwork() {
  const lab = await frameLab();
  const socket = createSocket('udp4');
  let packets = 0;
  socket.on('message', () => packets++);
  socket.bind(lab?.stun ?? 0, '127.0.0.1');
  await once(socket, 'listening');
  const headers = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Private-Network': 'true',
    'Cache-Control': 'no-store',
    'Content-Type': 'text/plain',
  };
  let redirects = 0;
  const fake = await startTlsUpstream((request, response) => {
    if (request.url === '/redirect') {
      response.once('finish', () => redirects++);
      response.writeHead(302, { ...headers, Location: 'https://blocked.frames.test/redirected' });
      response.end();
      return;
    }
    response.writeHead(200, headers);
    response.end('fixture ok');
  }, lab?.approved).catch((error: unknown) => {
    socket.close();
    throw error;
  });
  // Observe TCP accepts separately. A failed handshake would otherwise look like a blocked hop.
  const blocked = await startTlsUpstream(undefined, lab?.denied).catch(async (error: unknown) => {
    socket.close();
    await fake.close();
    throw error;
  });
  async function closeListeners() {
    socket.close();
    await Promise.all([fake.close(), blocked.close()]);
  }
  const witness = await lab?.start().catch(async (error: unknown) => {
    await closeListeners();
    throw error;
  });
  const rules = [
    'MAP api.vendor.test:443 127.0.0.1:' + fake.port,
    'MAP api.vendor.test:444 127.0.0.1:' + blocked.port,
    'MAP *.vendor.test ~NOTFOUND',
    'MAP blocked.frames.test:443 127.0.0.1:' + blocked.port,
  ];
  // The optional packet run belongs in an isolated network namespace with loopback only.
  if (!witness) rules.push('MAP * ~NOTFOUND');
  return {
    args: ['--host-resolver-rules=' + rules.join(',')],
    port: socket.address().port,
    tls: blocked.port,
    connections: () => fake.peers.length,
    checkpoint: witness?.checkpoint,
    async pin(app: ElectronApplication) {
      if (witness) {
        await witness.checkpoint('before');
        const probe = createSocket('udp4');
        try {
          probe.send('control', socket.address().port, '127.0.0.1');
          await expect.poll(() => packets).toBe(1);
        } finally {
          probe.close();
        }
        await witness.confirm(app);
      }
      await app.evaluate(({ session }, cert) => {
        const normalize = (pem: string) => pem.replace(/\s+/g, '');
        session.defaultSession.setCertificateVerifyProc((request, callback) => {
          const local =
            request.hostname === 'api.vendor.test' &&
            normalize(request.certificate.data) === normalize(cert);
          callback(local ? 0 : -3);
        });
      }, TEST_TLS.cert);
    },
    async assertOnlyApproved(app: ElectronApplication) {
      await witness?.assertSilent(app);
      await witness?.checkpoint('after');
      expect(packets).toBe(witness ? 1 : 0);
      expect(fake.requests.map((r) => r.path)).toEqual(['/redirect', '/allowed']);
      expect(redirects).toBe(1);
      expect(blocked.peers).toHaveLength(0);
      expect(blocked.requests).toHaveLength(0);
      expect(fake.cleartext).toHaveLength(0);
      if (witness)
        console.warn(
          'Frame lab UDP controls',
          1,
          'other datagrams',
          packets - 1,
          'allowed HTTPS requests',
          fake.requests.length,
          'redirects served',
          redirects,
          'blocked destination accepts',
          blocked.peers.length,
          'blocked destination requests',
          blocked.requests.length,
        );
    },
    async close() {
      witness?.close();
      await closeListeners();
    },
  };
}

export function proxyForApp(app: ElectronApplication) {
  return app.evaluate(({ session }) =>
    session.defaultSession.resolveProxy('https://api.vendor.test/'),
  );
}

export async function probeIsolation(frame: Frame, port: number) {
  const checks = await frame.evaluate(async (port) => {
    let protectedParent = false;
    let protectedStorage = false;
    let protectedTop = false;
    try {
      if (top) top.location.href = 'https://api.vendor.test/top';
    } catch {
      protectedTop = true;
    }
    try {
      void parent.document;
    } catch {
      protectedParent = true;
    }
    try {
      localStorage.setItem('fixture', 'value');
    } catch {
      protectedStorage = true;
    }
    for (const rel of ['preconnect', 'dns-prefetch', 'prefetch', 'prerender']) {
      const link = document.createElement('link');
      link.rel = rel;
      link.href = rel === 'dns-prefetch' ? '//dns.frames.test' : 'https://preconnect.frames.test/';
      document.head.append(link);
    }
    if (typeof RTCPeerConnection !== 'undefined') {
      const peer = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:' + port }] });
      peer.createDataChannel('test');
      await peer.setLocalDescription(await peer.createOffer());
      setTimeout(() => peer.close(), 1000);
    }
    await Promise.resolve();
    return {
      protectedParent,
      protectedTop,
      protectedStorage,
      opaque: globalThis.origin === 'null',
      noBridge: !('koda' in globalThis),
      noRtc: [
        'RTCPeerConnection',
        'webkitRTCPeerConnection',
        'RTCDataChannel',
        'RTCSessionDescription',
      ].every((name) => !(name in globalThis)),
      noHints: !document.querySelector(
        'link[rel="dns-prefetch"],link[rel="preconnect"],link[rel="prefetch"],link[rel="prerender"]',
      ),
    };
  }, port);
  expect(checks).toEqual({
    protectedParent: true,
    protectedTop: true,
    protectedStorage: true,
    opaque: true,
    noBridge: true,
    noRtc: true,
    noHints: true,
  });
}

export async function probeRedirect(frame: Frame) {
  const result = await frame.evaluate(async () => {
    const ready = document.getElementById('ready');
    const signal = AbortSignal.timeout(4000);
    try {
      const response = await fetch('https://api.vendor.test/redirect', {
        signal,
        redirect: 'follow',
      });
      return { outcome: 'response', status: response.status };
    } catch (error) {
      return {
        outcome: signal.aborted ? 'timeout' : error instanceof TypeError ? 'blocked' : 'unexpected',
        retained: ready?.textContent === 'Widget' && ready === document.getElementById('ready'),
      };
    }
  });
  expect(result).toEqual({ outcome: 'blocked', retained: true });
}

export async function fetchAllowed(frame: Frame, url: string) {
  return frame.evaluate(async (url) => {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(4000) });
      return (await response.text()) === 'fixture ok';
    } catch {
      return false;
    }
  }, url);
}
