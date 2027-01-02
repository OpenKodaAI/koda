import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import type { HarnessOptions, Harness } from '@/services/data/test-harness';
import { setupSection } from '../sections/settings-test';
import { VoiceSection } from './VoiceSection';

const row = async (id: string) =>
  waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-setting="${id}"]`);
    if (!found) throw new Error('No row ' + id);
    return within(found);
  });
async function show(
  options: HarnessOptions & { prepare?: (h: Pick<Harness, 'core'>) => void } = {},
  locale: 'en' | 'pt-BR' = 'en',
) {
  const h = await setupSection(options, locale);
  options.prepare?.(h);
  h.show(
    <MemoryRouter>
      <VoiceSection />
    </MemoryRouter>,
  );
  await row('dictationWith');
  return h;
}
function connect({ core }: Pick<Harness, 'core'>, kind: 'transcription' | 'speech') {
  const { providers } = core.state;
  const template = providers.models.find(
    (m) => m.enabled && m.available && m.profile.runtime === 'native',
  )!;
  const id: typeof template.id = `${template.connectionId}:${kind}`;
  providers.models.push({
    ...template,
    id,
    profile: { ...template.profile, kind, slug: kind, name: 'Fixture ' + kind },
  });
  return id;
}

describe('L14 §5.5: dictation in the settings', () => {
  it('says that nothing transcribes yet, and who could', async () => {
    await show();
    const way = await row('dictationWith');
    expect(way.getByText(/^Nothing yet, so the microphone/)).toBeInTheDocument();
    expect(way.getByText(/These have one: Mistral, OpenAI\./)).toBeInTheDocument();
    expect(way.getByRole('link', { name: 'Connect a provider' })).toHaveAttribute(
      'href',
      '/providers',
    );
    const language = await row('dictationLanguage');
    expect(language.getByRole('combobox')).toHaveTextContent('Automatic');
  });

  it('downloads the model after a press, and removes it after a question', async () => {
    const h = await show();
    const model = await row('speechModel');
    expect(
      model.getByText(
        'Whisper small, 240 MB, from huggingface.co. Your recordings never leave this computer.',
      ),
    ).toBeInTheDocument();
    expect(h.callsTo('voice.downloadModel')).toHaveLength(0);
    fireEvent.click(model.getByRole('button', { name: 'Download (240 MB)' }));
    expect(await model.findByRole('progressbar', {}, { timeout: 3000 })).toBeInTheDocument();
    fireEvent.click(model.getByRole('button', { name: 'Cancel' }));
    await model.findByRole('button', { name: 'Download (240 MB)' });
    h.core.state.voice.speech.state = 'ready';
    h.core.kernel.change('voice', null, 'invalidate');
    expect(await model.findByText('Ready')).toBeInTheDocument();
    const way = await row('dictationWith');
    expect(await way.findByText('Used now: This computer')).toBeInTheDocument();
    fireEvent.click(model.getByRole('button', { name: 'Remove' }));
    const asked = await screen.findByRole('dialog');
    expect(asked).toHaveTextContent('Frees 240 MB.');
    fireEvent.click(within(asked).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(h.callsTo('voice.removeModel')).toHaveLength(2));
    await model.findByRole('button', { name: 'Download (240 MB)' });
  });

  it('lets a person choose the model of a provider, which then comes first', async () => {
    let id = '';
    const h = await show({
      prepare: (made) => {
        id = connect(made, 'transcription');
        made.core.state.voice.speech.state = 'ready';
      },
    });
    const way = await row('dictationWith');
    expect(way.queryByRole('link')).toBeNull();
    fireEvent.click(way.getByRole('combobox'));
    fireEvent.click(await screen.findByRole('option', { name: /Fixture transcription/ }));
    await waitFor(() =>
      expect(h.callsTo('settings.set')[0]?.input).toMatchObject({
        key: 'voice.dictationWith',
        value: id,
      }),
    );
    expect(await way.findByText(/^Used now: Fixture transcription, /)).toBeInTheDocument();
  });

  it('shows a phone how it is, and leaves the change to the computer', async () => {
    await show({ target: 'pwa' });
    expect((await row('dictationWith')).getByRole('combobox')).toBeDisabled();
    expect((await row('speechModel')).queryByRole('button')).toBeNull();
    expect((await row('dictationLanguage')).getByRole('combobox')).toBeEnabled();
    expect((await row('microphone')).getByText(/^The browser asks/)).toBeInTheDocument();
  });

  it('has a field to try it', async () => {
    await show();
    const field = await row('tryDictation');
    expect(field.getByRole('textbox', { name: 'Try dictation' })).toHaveAttribute(
      'placeholder',
      'Press the microphone and say something',
    );
  });
});

describe('L14 §5.5.2: the microphone of the system', () => {
  it('asks the system from here, and says what it answered', async () => {
    const h = await show({
      target: 'desktop',
      prepare: ({ core }) => void (core.state.voice.speech.microphone = 'not-determined'),
    });
    const microphone = await row('microphone');
    fireEvent.click(await microphone.findByRole('button', { name: 'Ask now' }));
    expect(await microphone.findByText('Allowed')).toBeInTheDocument();
    expect(h.callsTo('voice.allowMicrophone')[0]?.input).toMatchObject({ action: 'ask' });
  });

  it.each([
    ['denied', 'Not allowed by the system.'],
    ['restricted', 'Your organization does not allow the microphone on this computer.'],
    ['unsupported', 'This system does not ask. Try dictation below to find out.'],
    ['unknown', 'Koda cannot read this from the system. Try dictation below to find out.'],
  ] as const)('says what %s means', async (state, words) => {
    await show({
      target: 'desktop',
      prepare: ({ core }) => void (core.state.voice.speech.microphone = state),
    });
    const microphone = await row('microphone');
    expect(await microphone.findByText(words)).toBeInTheDocument();
    expect(microphone.queryByRole('button', { name: 'Ask now' })).toBeNull();
  });

  it('reads it again when a person comes back from the settings of the system', async () => {
    const h = await show({
      target: 'desktop',
      prepare: ({ core }) => void (core.state.voice.speech.microphone = 'denied'),
    });
    const microphone = await row('microphone');
    await microphone.findByText('Not allowed by the system.');
    h.core.state.voice.speech.microphone = 'granted';
    fireEvent.focus(window);
    expect(await microphone.findByText('Allowed')).toBeInTheDocument();
  });
});

describe('L14 §5.5: reading aloud', () => {
  it('names the connected model that reads', async () => {
    await show({ prepare: (made) => void connect(made, 'speech') });
    const voice = await row('readAloudWith');
    expect(await voice.findByText(/^Fixture speech, /)).toBeInTheDocument();
    expect(voice.queryByRole('link')).toBeNull();
  });

  it('says in Portuguese which providers have a voice when the system has none', async () => {
    await show({}, 'pt-BR');
    const voice = await row('readAloudWith');
    expect(voice.getByText('Nada ainda')).toBeInTheDocument();
    expect(voice.getByText(/Provedores com vozes: Google, Mistral\./)).toBeInTheDocument();
    expect((await row('speechModel')).getByText(/Suas gravações nunca saem/)).toBeInTheDocument();
  });
});
