import { describe, expect, it } from 'vitest';
import { OS_PERMISSIONS } from '@koda/contracts/views/permissions';
import en from '../../renderer/src/app/permission-guide/i18n/en.json';
import ptBR from '../../renderer/src/app/permission-guide/i18n/pt-BR.json';
import { paneOf } from './panes';
import { viewOf, type Look, type Scene } from './view';

const look: Look = {
  locale: 'en',
  theme: 'dark',
  still: false,
  side: 'left',
  bundle: { path: '/Applications/Koda.app', name: 'Koda', place: 'installed' },
  icon: 'data:image/png;base64,AA==',
};
type Ask = Extract<Scene, { phase: 'ask' }>;
const ask = (kind: Ask['kind'], version: string, more: Partial<Ask> = {}): Scene => ({
  ...{ phase: 'ask', kind, stale: false, watched: true, at: 1, of: 1 },
  pane: paneOf(kind, version, 'dev.koda.app'),
  ...more,
});
const acts = (scene: Scene, more: Partial<Look> = {}) =>
  viewOf(scene, { ...look, ...more }).buttons.map(({ act }) => act);

describe('asking', () => {
  it('shows the app to drag, and the two other ways', () => {
    const view = viewOf(ask('accessibility', '26.1', { of: 2 }), look);
    expect(view).toMatchObject({
      way: 'drag',
      how: 'Drag Koda into the list “Accessibility”. If Koda is there already, turn on its switch.',
      note: null,
      steps: { at: 1, of: 2, label: 'Step 1 of 2' },
      app: { name: 'Koda', icon: look.icon, hint: 'Drag me' },
    });
    expect(view.buttons.map(({ act }) => act)).toEqual(['finder', 'settings', 'skip']);
  });

  it('asks for the + where the list takes no drag', () => {
    const view = viewOf(ask('accessibility', '27.3'), look);
    expect(view.way).toBe('add');
    // The name of its place too, for a person who sees another page.
    expect(view.how).toContain(
      'In Privacy & Security, press + under “System & App Protection Override” and choose Koda.',
    );
    // Apple recommends to choose the apps (support.apple.com/149699), and so does Koda.
    expect(view.how).toContain('choose the apps that your agents may use');
    // The second list of that page is for sound alone.
    expect(viewOf(ask('screen', '27.3'), look).how).toBe(
      'In Privacy & Security, press the first + under “Screen & System Audio Recording” and choose Koda.',
    );
    expect(view.app).toEqual({ name: 'Koda', icon: look.icon, hint: 'Drag me' });
  });

  it('never offers the app to a page that takes none', () => {
    const view = viewOf(ask('microphone', '26.1'), look);
    expect(view).toMatchObject({ way: 'switch', app: null, steps: null });
    expect(view.how).toBe('Under “Microphone”, turn on the switch next to Koda.');
    expect(acts(ask('microphone', '26.1'))).toEqual(['settings', 'skip']);
  });

  it('asks the person where nobody can see the answer', () => {
    const view = viewOf(ask('localNetwork', '26.1', { watched: false }), look);
    expect(view.buttons[0]).toEqual({ act: 'done', label: 'Done', main: true });
  });

  it('says that an old grant has to go first', () => {
    const view = viewOf(ask('accessibility', '26.1', { stale: true, watched: false }), look);
    expect(view.note).toContain('press −');
  });

  it('names the app of a development build', () => {
    const bundle = { path: '/x/Electron.app', name: 'Electron', place: 'development' as const };
    const view = viewOf(ask('screen', '26.1'), { ...look, bundle });
    expect(view.app?.name).toBe('Electron');
    expect(view.note).toBe('Development build: macOS calls it “Electron”.');
  });

  it('leaves out a name that nobody could check in a language', () => {
    const view = viewOf(ask('accessibility', '27.1'), { ...look, locale: 'pt-BR' });
    expect(view.how).toBe(ptBR.how.dragNoName);
  });
});

it('ends a step and the whole of it with other words', () => {
  const given = (at: number): Scene => ({ phase: 'given', kind: 'screen', at, of: 2 });
  expect(viewOf(given(1), look).reason).toBe(en.given.more);
  expect(viewOf(given(2), look).reason).toBe(en.given.last);
  expect(acts(given(2))).toEqual([]);
});

it('offers the restart and the move, and a way around them', () => {
  expect(acts({ phase: 'restart' })).toEqual(['restart', 'close']);
  expect(acts({ phase: 'move', place: 'copy' })).toEqual(['move', 'close']);
  expect(viewOf({ phase: 'move', place: 'image' }, look).reason).toBe(en.move.image);
});

it('leaves no gap in any words', () => {
  const places = ['installed', 'development'] as const;
  for (const locale of ['en', 'pt-BR'] as const)
    for (const kind of OS_PERMISSIONS)
      for (const version of ['13.0', '14.0', '26.1', '27.1', '27.3'])
        for (const place of places) {
          const view = viewOf(ask(kind, version, { at: 2, of: 3, stale: true }), {
            ...look,
            locale,
            bundle: { ...look.bundle, place },
          });
          const text = JSON.stringify(view);
          expect(text).not.toMatch(/\{\w+\}|“”|null”/);
        }
});

it('has the same words in both languages', () => {
  const shape = (value: unknown): unknown =>
    value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, shape(inner)]))
      : [...String(value).matchAll(/\{\w+\}/g)].map(([param]) => param).sort();
  expect(shape(ptBR)).toEqual(shape(en));
});
