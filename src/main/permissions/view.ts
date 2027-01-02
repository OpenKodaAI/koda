import type { GuideAct, GuideView } from '@koda/contracts/desktop-ipc';
import type { OsPermission } from '@koda/contracts/views/permissions';
import type { Bundle } from './bundle';
import type { Pane } from './panes';
import { fill, guideWords, type GuideWords } from './words';

/** What the guide is showing, without a word of it. */
export type Scene =
  | {
      phase: 'ask';
      kind: OsPermission;
      pane: Pane;
      stale: boolean;
      /** Koda sees by itself when it is done. */
      watched: boolean;
      at: number;
      of: number;
    }
  | { phase: 'given'; kind: OsPermission; at: number; of: number }
  | { phase: 'restart' }
  | { phase: 'move'; place: 'image' | 'copy' };

export interface Look {
  locale: GuideView['locale'];
  theme: GuideView['theme'];
  still: boolean;
  side: GuideView['side'];
  bundle: Bundle;
  /** A data URL. */
  icon: string;
}

const button = (
  words: GuideWords,
  act: GuideAct,
  label: keyof GuideWords['action'],
  main = false,
) => ({
  act,
  label: words.action[label],
  main,
});

function how(words: GuideWords, kind: OsPermission, pane: Pane, app: string): string {
  const name = words.pane[pane.name];
  if (pane.way === 'switch') return fill(words.how.switch, { pane: name ?? '', app });
  if (pane.way === 'drag')
    return name === null ? words.how.dragNoName : fill(words.how.drag, { pane: name });
  const text = kind === 'accessibility' ? words.how.addOverride : words.how.add;
  return fill(text, { pane: name ?? '', app });
}

/** Everything the page shows for a scene (`docs/spec/16-permissions.md` §3). */
export function viewOf(scene: Scene, look: Look): GuideView {
  const words = guideWords(look.locale);
  const { bundle } = look;
  const base = {
    locale: look.locale,
    theme: look.theme,
    still: look.still,
    side: look.side,
    way: 'switch' as const,
    how: null,
    note: null,
    steps: null,
    app: null,
    closeLabel: words.action.close,
  };
  const steps = (at: number, of: number) =>
    of > 1 ? { at, of, label: fill(words.step, { at, of }) } : null;
  const last = (at: number, of: number) => at === of;

  switch (scene.phase) {
    case 'ask': {
      const { kind, pane } = scene;
      const takesApp = pane.way !== 'switch';
      const notes = [
        ...(scene.stale && takesApp ? [words.note.stale] : []),
        ...(pane.way === 'add' && !scene.stale ? [words.note.drop] : []),
        ...(bundle.place === 'development'
          ? [fill(words.note.development, { app: bundle.name })]
          : []),
      ];
      return {
        ...base,
        phase: 'ask',
        way: pane.way,
        title: words.title[kind],
        reason: words.reason[kind],
        how: how(words, kind, pane, bundle.name),
        note: notes.join(' ') || null,
        steps: steps(scene.at, scene.of),
        app: takesApp ? { name: bundle.name, icon: look.icon, hint: words.drag } : null,
        buttons: [
          ...(scene.watched ? [] : [button(words, 'done', 'done', true)]),
          ...(takesApp ? [button(words, 'finder', 'finder')] : []),
          button(words, 'settings', 'settings'),
          button(words, 'skip', last(scene.at, scene.of) ? 'notNow' : 'skip'),
        ],
      };
    }
    case 'given':
      return {
        ...base,
        phase: 'given',
        title: words.given.title,
        reason: last(scene.at, scene.of) ? words.given.last : words.given.more,
        steps: steps(scene.at, scene.of),
        buttons: [],
      };
    case 'restart':
      return {
        ...base,
        phase: 'restart',
        title: words.restart.title,
        reason: words.restart.reason,
        buttons: [button(words, 'restart', 'restart', true), button(words, 'close', 'later')],
      };
    case 'move':
      return {
        ...base,
        phase: 'move',
        title: words.move.title,
        reason: words.move[scene.place],
        buttons: [button(words, 'move', 'move', true), button(words, 'close', 'notNow')],
      };
  }
}
