import { EventEmitter } from 'node:events';
import { beforeEach, expect, it, vi } from 'vitest';
import {
  GUIDE_CHANNELS,
  type GuideAct,
  type GuideBridge,
  type GuideView,
} from '@koda/contracts/desktop-ipc';

const ipcRenderer = Object.assign(new EventEmitter(), { send: vi.fn() });
const exposed: Record<string, unknown> = {};
vi.mock('electron', () => ({
  ipcRenderer,
  contextBridge: {
    exposeInMainWorld: (name: string, api: unknown) => void (exposed[name] = api),
  },
}));
await import('./permission-guide');
const bridge = exposed['kodaGuide'] as GuideBridge;
const view = { title: 'Let Koda see the screen' } as GuideView;

beforeEach(() => ipcRenderer.send.mockClear());

it('hands the page three things and no more', () => {
  expect(Object.keys(exposed)).toEqual(['kodaGuide']);
  expect(Object.keys(bridge).sort()).toEqual(['act', 'height', 'onView']);
});

it('keeps a view that came before the page listened', () => {
  ipcRenderer.emit(GUIDE_CHANNELS.view, {}, view);
  const heard: GuideView[] = [];
  const stop = bridge.onView((next) => heard.push(next));
  expect(heard).toEqual([view]);
  ipcRenderer.emit(GUIDE_CHANNELS.view, {}, { ...view, title: 'Next' });
  stop();
  ipcRenderer.emit(GUIDE_CHANNELS.view, {}, view);
  expect(heard.map(({ title }) => title)).toEqual([view.title, 'Next']);
});

it('sends only words of the list, and a height that is one', () => {
  bridge.act('drag');
  bridge.act('open /etc/passwd' as GuideAct);
  bridge.height(300);
  bridge.height(Number.NaN);
  expect(ipcRenderer.send.mock.calls).toEqual([
    [GUIDE_CHANNELS.act, 'drag'],
    [GUIDE_CHANNELS.height, 300],
  ]);
});
