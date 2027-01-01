import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { wrapClient } from '@/services/data/test-harness';
import { sectionViews } from '../components/section-views';
import { setupSection } from './settings-test';

const Profile = sectionViews.profile;
const png = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  ),
  (c) => c.charCodeAt(0),
);
describe('Local profile (L26 §5.3)', () => {
  it('saves only the field that was left, and clears the email explicitly', async () => {
    const h = await setupSection();
    await h.client.profile.update({ email: 'example@example.test' });
    h.show(<Profile />);
    const name = await screen.findByLabelText('Display name');
    fireEvent.change(name, { target: { value: '  Lúcia Silva ' } });
    fireEvent.blur(name);
    await screen.findByDisplayValue('Lúcia Silva');
    expect(h.callsTo('profile.update').at(-1)?.input).not.toHaveProperty('email');
    const email = screen.getByLabelText('Email');
    fireEvent.change(email, { target: { value: '' } });
    fireEvent.keyDown(email, { key: 'Enter' });
    await waitFor(async () => expect((await h.client.profile.get({})).email).toBeNull());
  });
  it('puts back the stored name on Escape and when the field is left empty', async () => {
    const h = await setupSection();
    h.show(<Profile />);
    const name = await screen.findByLabelText<HTMLInputElement>('Display name');
    const stored = name.value;
    fireEvent.change(name, { target: { value: 'Somebody' } });
    fireEvent.keyDown(name, { key: 'Escape' });
    expect(name).toHaveValue(stored);
    fireEvent.change(name, { target: { value: '   ' } });
    fireEvent.blur(name);
    expect(name).toHaveValue(stored);
    expect(h.callsTo('profile.update')).toHaveLength(0);
  });
  it('keeps what was typed when the Core refuses it, and says why', async () => {
    const h = await setupSection();
    h.show(<Profile />);
    const email = await screen.findByLabelText('Email');
    fireEvent.change(email, { target: { value: 'not an address' } });
    fireEvent.blur(email);
    expect(await screen.findByRole('alert')).toHaveTextContent('valid email');
    expect(email).toHaveValue('not an address');
  });
  it('uses a native one-use grant and clears the current avatar (L26 AC 26)', async () => {
    const h = await setupSection({ target: 'desktop' });
    h.core.state.files.offer({ name: 'photo.png', bytes: png });
    h.show(<Profile />);
    fireEvent.click(await screen.findByRole('button', { name: 'Choose photo' }));
    const clear = await screen.findByRole('button', { name: 'Remove photo' });
    expect(h.callsTo('uploads.fromPaths')).toHaveLength(1);
    expect(h.callsTo('profile.setAvatar')[0]?.input).toMatchObject({
      uploadId: expect.any(String),
    });
    fireEvent.click(clear);
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Remove photo' })).not.toBeInTheDocument(),
    );
    expect(h.callsTo('profile.clearAvatar')).toHaveLength(1);
  });
  it('L26 AC 26: a profile read started before the photo change cannot hide the saved photo', async () => {
    let release: (() => void) | undefined;
    let hold = false;
    const h = await setupSection({
      target: 'desktop',
      client: ({ client }) =>
        wrapClient(client, (path, call) => async (input, options) => {
          const value = await call(input, options);
          if (hold && path === 'profile.get') {
            hold = false;
            await new Promise<void>((resolve) => {
              release = resolve;
            });
          }
          return value;
        }),
    });
    h.core.state.files.offer({ name: 'photo.png', bytes: png });
    h.show(<Profile />);
    const choose = await screen.findByRole('button', { name: 'Choose photo' });
    hold = true;
    const entry = h.layer.cache.entry('profile.get', {});
    let read: Promise<void> | undefined;
    act(() => {
      read = h.layer.cache.refetch(entry.key);
    });
    await waitFor(() => expect(release).toBeDefined());
    fireEvent.click(choose);
    await screen.findByRole('button', { name: 'Remove photo' });
    await act(async () => {
      release?.();
      await read;
    });
    expect((await h.core.client.profile.get({})).avatarUrl).toBeDefined();
    expect(screen.getByRole('button', { name: 'Remove photo' })).toBeInTheDocument();
  });
  it('releases a rejected browser receipt and keeps the chooser usable in Portuguese', async () => {
    const h = await setupSection({}, 'pt-BR');
    h.show(<Profile />);
    const input = await screen.findByLabelText('Enviar foto');
    fireEvent.change(input, { target: { files: [new File(['text'], 'photo.png')] } });
    await screen.findByRole('alert');
    await waitFor(() => expect(h.callsTo('uploads.cancel')).toHaveLength(1));
    expect(screen.getByRole('button', { name: 'Escolher foto' })).toBeEnabled();
    expect((await h.client.profile.get({})).avatarUrl).toBeUndefined();
  });
});
