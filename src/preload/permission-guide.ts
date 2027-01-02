import { contextBridge, ipcRenderer } from 'electron';
import {
  GUIDE_ACTS,
  GUIDE_CHANNELS,
  type GuideBridge,
  type GuideView,
} from '@koda/contracts/desktop-ipc';

/**
 * All that the page of the permission guide can do (`docs/spec/16-permissions.md` §5): hear what it
 * shows, answer with one word of the list, and say how tall it is. It has no port to the Core, and
 * main checks both answers again.
 */
let latest: GuideView | undefined;
const listeners = new Set<(view: GuideView) => void>();
// Main can send before the page has drawn for the first time.
ipcRenderer.on(GUIDE_CHANNELS.view, (_event, view: GuideView) => {
  latest = view;
  for (const listener of listeners) listener(view);
});

const bridge: GuideBridge = {
  onView(listener) {
    listeners.add(listener);
    if (latest) listener(latest);
    return () => void listeners.delete(listener);
  },
  act(act) {
    if (GUIDE_ACTS.includes(act)) ipcRenderer.send(GUIDE_CHANNELS.act, act);
  },
  height(px) {
    if (Number.isFinite(px)) ipcRenderer.send(GUIDE_CHANNELS.height, px);
  },
};

contextBridge.exposeInMainWorld('kodaGuide', bridge);
