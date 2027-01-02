import { expect, it, vi } from 'vitest';
import { createInProcessClient } from '..';
import { sizeOf, SPEECH_FILES } from '../../speech/model';
import { fakeHostBridge, openTestCore } from '../testing';

it('L14 §5.5.1, §5.5.2: serves dictation on this computer and the microphone of the system', async ({
  onTestFinished,
}) => {
  const actions: string[] = [];
  const t = openTestCore({ flavour: 'desktop' }, undefined, {
    ports: {
      // No test reaches the host of the model.
      network: { testProviderBase: 'http://127.0.0.1:9' },
      hostBridge: fakeHostBridge({
        'vault.anchorRead': () => ({ unsupported: true }),
        'os.microphone': ({ action }) => {
          actions.push(action);
          return { state: 'denied', openedSettings: action === 'settings' };
        },
      }),
    },
  });
  onTestFinished(() => t.close());
  t.core.markReady();
  const { voice } = createInProcessClient(t.core, 'local-desktop', 'win-1');
  const phone = createInProcessClient(t.core, 'device:dev_01J0000000000000000000000A', 'phone');
  expect(await voice.setup({})).toMatchObject({
    with: 'auto',
    language: 'auto',
    route: null,
    models: [],
    local: { state: 'absent', received: 0, bytes: sizeOf(SPEECH_FILES), host: 'huggingface.co' },
  });
  expect(sizeOf(SPEECH_FILES)).toBe(251_846_613);

  await expect(phone.voice.downloadModel({})).rejects.toMatchObject({ code: 'rpc.forbidden' });
  await voice.downloadModel({});
  await vi.waitFor(async () =>
    expect((await voice.setup({})).local).toMatchObject({ state: 'failed', problem: 'network' }),
  );
  await voice.removeModel({});
  expect((await voice.setup({})).local.state).toBe('absent');

  expect(await voice.microphone({})).toEqual({ state: 'denied' });
  expect((await voice.allowMicrophone({ action: 'settings' })).value).toEqual({
    state: 'denied',
    openedSettings: true,
  });
  expect(actions).toEqual(['read', 'settings']);
});
