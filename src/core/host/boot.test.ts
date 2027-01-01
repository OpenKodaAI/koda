import { expect, it, vi } from 'vitest';
import { bridgeKeyWrapper, createPortServer, openCoreWithRestore } from '../api';
import {
  CLOSED_PROVIDER_BASE,
  createInProcessClient,
  fakeHostBridge,
  fakeOsUser,
  openTestCore,
  testKeyWrapper,
} from '../api/testing';
import type { FakeClock } from '../kernel';
import { tempDir, testKernel } from '../kernel/testing';
import { createHostChannel, type HostChannel } from './bridge-channel';

const UNWRAP_MS = 2_000;

async function setupDesktop(dataDir: string) {
  const osUser = fakeOsUser({ homeDir: dataDir });
  const hostBridge = fakeHostBridge({ 'vault.anchorRead': () => ({ unsupported: true }) });
  const initial = openTestCore({ flavour: 'desktop' }, dataDir, {
    ports: { keyWrapper: testKeyWrapper(), hostBridge, osUser },
  });
  try {
    const status = await createInProcessClient(initial.core).vault.status({});
    expect(status.state).toBe('unlocked');
    return { config: { ...initial.core.config, coreEpoch: 2 }, osUser };
  } finally {
    initial.close();
  }
}

function slowMain(clock: FakeClock) {
  const wrapper = testKeyWrapper();
  const ready: number[] = [];
  let requests = 0;
  const channel: HostChannel = createHostChannel({
    clock,
    exit: () => {
      throw new Error('Unexpected Core exit during boot');
    },
    post(message) {
      if (message.type === 'ready') ready.push(message.coreEpoch);
      if (message.type !== 'call') return;
      const reply = (result: unknown) =>
        channel.handle({ type: 'reply', id: message.id, ok: true, result }, []);
      if (message.method === 'legacy.readUiSettings') reply(null);
      if (message.method === 'os.globalShortcut.register') reply({ ok: true });
      if (message.method === 'os.environment')
        reply({ systemLanguages: ['en-US'], reducedMotion: false });
      if (message.method === 'vault.backend') void wrapper.backend().then(reply);
      if (message.method === 'vault.anchorRead') reply({ unsupported: true });
      if (message.method === 'vault.unwrap') {
        requests++;
        clock.setTimer(UNWRAP_MS, () => {
          void wrapper.unwrap(message.params.wrapped).then((key) => reply({ key }));
        });
      }
    },
  });
  return { channel, ready, unwrapRequests: () => requests };
}

it('L01 §5.2: ready and system.boot serve a returning desktop while the host delays unwrap for 2 s', async () => {
  const data = tempDir();
  const kernel = testKernel();
  const { clock } = kernel;
  const main = slowMain(clock);
  const { channel } = main;
  try {
    const { config, osUser } = await setupDesktop(data.path);
    const start = clock.now();
    const core = await openCoreWithRestore(config, {
      ...kernel,
      runtime: { platform: 'linux', node: process.versions.node },
      osUser,
      network: { testProviderBase: CLOSED_PROVIDER_BASE },
      hostBridge: channel.bridge,
      keyWrapper: bridgeKeyWrapper(channel.bridge),
      host: channel.host,
    });
    try {
      channel.ready(core, createPortServer(core), clock.now() - start);
      const client = createInProcessClient(core);
      const vault = client.vault.status({});
      const finished = vi.fn();
      void vault.then(finished);
      await vi.waitFor(() => expect(main.unwrapRequests()).toBe(1));
      expect(main.ready).toEqual([2]);
      expect(core.lifecycle.state).toBe('ready');
      expect((await client.system.boot({})).hello.coreEpoch).toBe(2);
      clock.advance(UNWRAP_MS - 1);
      await new Promise((resolve) => setImmediate(resolve));
      expect(finished).not.toHaveBeenCalled();
      clock.advance(1);
      expect((await vault).state).toBe('unlocked');
      expect(main.unwrapRequests()).toBe(1);
    } finally {
      core.close();
    }
  } finally {
    data.cleanup();
  }
});
