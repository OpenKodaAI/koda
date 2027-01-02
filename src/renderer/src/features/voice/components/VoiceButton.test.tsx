import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { advance, device, installDevice, showMicrophone } from '../voice-test';

installDevice();
const button = (name: string | RegExp = 'Dictate') => screen.findByRole('button', { name });
const open = async (name: string | RegExp = 'Dictate') => {
  fireEvent.click(await button(name));
  return screen.findByRole('dialog');
};

describe('L14 §5.5: the microphone without a way to transcribe', () => {
  it('says what is missing at the button, and asks nobody for a download or a microphone', async () => {
    const h = await showMicrophone();
    expect(h.callsTo('voice.setup')).toHaveLength(1);
    const asked = await open();
    expect(asked).toHaveTextContent('Speak instead of typing');
    expect(asked).toHaveTextContent('your recordings never leave it');
    expect(asked).toHaveTextContent('Downloaded once, from huggingface.co.');
    expect(
      within(asked).getByRole('button', { name: 'Use on this computer (240 MB)' }),
    ).toBeEnabled();
    expect(screen.getByLabelText('address')).toHaveTextContent('/chat');
    expect(h.callsTo('voice.downloadModel')).toHaveLength(0);
    expect(device.request).not.toHaveBeenCalled();
  });

  it('downloads after the yes, shows how far it is and records when it arrived', async () => {
    const h = await showMicrophone();
    fireEvent.click(within(await open()).getByRole('button', { name: /^Use on this computer/ }));
    await advance(900);
    expect(h.callsTo('voice.downloadModel')).toHaveLength(1);
    expect(await screen.findByRole('progressbar')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toHaveTextContent(/24 MB of 240 MB/);
    expect(device.request).not.toHaveBeenCalled();
    await advance(9000);
    expect(await button('Stop dictation')).toBeEnabled();
    expect(device.request).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('starts nothing after the window was closed, and the button tells how far it is', async () => {
    const h = await showMicrophone();
    const asked = await open();
    fireEvent.click(within(asked).getByRole('button', { name: /^Use on this computer/ }));
    await advance(900);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(await button(/^Dictate: the speech model is at \d+%$/)).toBeEnabled();
    await advance(9000);
    expect(h.core.state.voice.speech.state).toBe('ready');
    expect(await button()).toBeEnabled();
    expect(device.request).not.toHaveBeenCalled();
  });

  it('waits for a press when the person went on with something else', async () => {
    await showMicrophone();
    fireEvent.click(within(await open()).getByRole('button', { name: /^Use on this computer/ }));
    vi.mocked(document.hasFocus).mockReturnValue(false);
    await advance(9000);
    expect(screen.getByRole('dialog')).toHaveTextContent('Dictation is ready.');
    expect(device.request).not.toHaveBeenCalled();
    fireEvent.click(await button('Start dictating'));
    await advance(100);
    expect(device.request).toHaveBeenCalledOnce();
  });

  it('cancels a download from the window', async () => {
    const h = await showMicrophone();
    fireEvent.click(within(await open()).getByRole('button', { name: /^Use on this computer/ }));
    await advance(900);
    fireEvent.click(await button('Cancel'));
    await advance(100);
    expect(h.callsTo('voice.removeModel')).toHaveLength(1);
    expect(await button(/^Use on this computer/)).toBeEnabled();
  });

  it.each([
    ['network', 'What arrived is kept'],
    ['damaged', 'arrived damaged'],
    ['no-space', 'The disk is full'],
  ] as const)('says why a download stopped (%s) and tries again', async (problem, words) => {
    const h = await showMicrophone({
      prepare: ({ core }) => void (core.state.voice.speech.fails = problem),
    });
    fireEvent.click(within(await open()).getByRole('button', { name: /^Use on this computer/ }));
    await advance(500);
    expect(await screen.findByRole('alert')).toHaveTextContent(words);
    fireEvent.click(await button('Retry'));
    await advance(100);
    expect(h.callsTo('voice.downloadModel')).toHaveLength(2);
  });

  it('opens the exact place for a provider only when a person asks for it', async () => {
    await showMicrophone();
    fireEvent.click(within(await open()).getByRole('button', { name: 'Use a provider' }));
    await waitFor(() =>
      expect(screen.getByLabelText('address')).toHaveTextContent('/settings/voice'),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('offers only a provider where the model cannot run', async () => {
    await showMicrophone({
      prepare: ({ core }) => void (core.state.voice.speech.supported = false),
    });
    const asked = await open();
    expect(asked).toHaveTextContent('does not run on a Mac with an Intel processor');
    expect(
      within(asked)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Use a provider']);
  });

  it('tells a phone to set it up at the computer, and offers no download there', async () => {
    await showMicrophone({ target: 'pwa' });
    const asked = await open();
    expect(asked).toHaveTextContent('On your computer, open Settings, Providers, Voice.');
    expect(within(asked).queryByRole('button')).toBeNull();
  });

  it('says the same in Portuguese', async () => {
    await showMicrophone({}, 'pt-BR');
    const asked = await open('Ditar');
    expect(asked).toHaveTextContent('Fale em vez de digitar');
    expect(asked).toHaveTextContent('suas gravações nunca saem dele');
    expect(
      within(asked).getByRole('button', { name: 'Usar neste computador (240 MB)' }),
    ).toBeEnabled();
    expect(within(asked).getByRole('button', { name: 'Usar um provedor' })).toBeEnabled();
  });
});

it('is off, with its reason, where nothing can record', async () => {
  device.type = 'none';
  await showMicrophone();
  expect(await button('Dictation is unavailable on this device')).toBeDisabled();
});
