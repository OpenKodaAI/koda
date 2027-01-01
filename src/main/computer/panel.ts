import type { BridgeParams } from '@koda/contracts/host-bridge';
import * as z from 'zod';
import type { Box } from './own-windows';
import { panelBox } from './placement';
import { PANEL_CHANNELS as CHANNEL, type Surface } from './surface';

type Shown = BridgeParams<'computer.approvalPanel.show'>;

export interface PanelDeps {
  open(box: Box): Surface;
  /** The part of the screen that programs may use, in the unit of Electron. */
  workArea(displayId: string): Box | undefined;
  pointer(): { x: number; y: number };
  /** Gives the page its own port to the Core (L01 §3.1). */
  connect(surface: Surface): void;
  agentName(): string;
}

interface Open {
  shown: Shown;
  surface: Surface;
  visible: boolean;
  /** The screen that it is on, and where the pointer was when it got there. */
  area: Box;
  pointer: { x: number; y: number };
  height: number;
}

const same = (a: Box, b: Box) =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

const HeightSchema = z.number().min(0).max(10_000);

/**
 * The questions of a desktop session, in a window that never takes the focus (L23 §5.7, R54). The
 * page reads the approvals from the Core itself. Main knows their ids and nothing else.
 */
export function createPanel(deps: PanelDeps) {
  let current: Open | undefined;

  function close(): void {
    const was = current;
    current = undefined;
    was?.surface.close();
  }

  /** To another screen, or on one that changed. Otherwise no button moves under a hand. */
  function move(displayId: string): void {
    const area = deps.workArea(displayId);
    if (!current || !area || same(area, current.area)) return;
    current.area = area;
    current.pointer = deps.pointer();
    current.surface.place(panelBox(area, current.pointer, current.height));
  }

  const send = () =>
    current?.surface.send(CHANNEL.approvals, {
      ids: current.shown.approvalIds,
      agentName: deps.agentName(),
    });

  return {
    async show(shown: Shown): Promise<void> {
      if (current?.shown.sessionId === shown.sessionId) {
        current.shown = shown;
        move(shown.displayId);
        await current.surface.ready;
        send();
        return;
      }
      close();
      const area = deps.workArea(shown.displayId);
      // The questions are in the chat too.
      if (!area) return;
      const pointer = deps.pointer();
      const surface = deps.open(panelBox(area, pointer, 0));
      const mine: Open = { shown, surface, visible: false, area, pointer, height: 0 };
      current = mine;
      surface.onGone(() => {
        if (current === mine) current = undefined;
      });
      surface.on(CHANNEL.height, (raw) => {
        const height = HeightSchema.safeParse(raw);
        if (!height.success || current !== mine) return;
        mine.height = height.data;
        surface.place(panelBox(mine.area, mine.pointer, mine.height));
        // Only now is there something to see.
        if (!mine.visible && height.data > 0) surface.show();
        mine.visible ||= height.data > 0;
      });
      await surface.ready;
      if (current !== mine) return;
      send();
      deps.connect(surface);
    },

    /** The session of the panel has this screen now (R5210). */
    follow(session: Pick<Shown, 'sessionId' | 'displayId'>): void {
      if (current?.shown.sessionId === session.sessionId) move(session.displayId);
    },

    /** An empty list takes the panel away. */
    update(approvalIds: Shown['approvalIds']): void {
      if (!current) return;
      if (approvalIds.length === 0) return close();
      current.shown = { ...current.shown, approvalIds };
      send();
    },

    hide(sessionId: string): void {
      if (current?.shown.sessionId === sessionId) close();
    },

    close,
  };
}
