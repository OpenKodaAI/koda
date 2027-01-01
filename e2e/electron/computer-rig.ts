import { expect, type ElectronApplication } from '@playwright/test';
import type { DriverReply, DriverRequest } from '@koda/contracts/computer-driver';
import type { BridgeParams, CoreToMainMethod } from '@koda/contracts/host-bridge';
import type { MessagePortMain } from 'electron';

/** What `src/main/index.ts` shows to a test build, and what this file adds to it. */
interface Globals {
  kodaComputer: { handlers: Record<string, (params: unknown) => Promise<unknown>> };
  kodaSupervisor: { computer(message: { type: string }, port?: MessagePortMain): void };
  kodaDriver?: {
    port: MessagePortMain;
    last: number;
    open: Map<number, (reply: DriverReply) => void>;
  };
}

type Ask = DriverRequest extends infer R ? (R extends unknown ? Omit<R, 'id'> : never) : never;
export const SESSION = 'cus_01J00000000000000000000001' as const;

/** The calls of the Core to main, made by the test. The driver's port ends in the test too. */
export async function computerRig(app: ElectronApplication) {
  await app.evaluate(() => {
    const globals = globalThis as unknown as Globals;
    const { kodaSupervisor: supervisor } = globals;
    const real = supervisor.computer.bind(supervisor);
    supervisor.computer = (message, port) => {
      if (message.type !== 'computerDriver.port' || !port) return real(message, port);
      const driver = { port, last: 0, open: new Map<number, (reply: DriverReply) => void>() };
      port.on('message', ({ data }) => {
        const reply = data as DriverReply;
        driver.open.get(reply.id)?.(reply);
        driver.open.delete(reply.id);
      });
      port.start();
      globals.kodaDriver = driver;
    };
  });

  const call = <M extends CoreToMainMethod>(method: M, params: BridgeParams<M>) =>
    app.evaluate(
      async (_electron, [name, input]) => {
        const { handlers } = (globalThis as unknown as Globals).kodaComputer;
        try {
          return { value: await handlers[name]?.(input) };
        } catch (error) {
          return { code: (error as { code?: string }).code ?? 'unknown' };
        }
      },
      [method, params] as const,
    );
  /** How long main needs for each of `count` calls after a first one, without the way to this test. */
  const timed = <M extends CoreToMainMethod>(method: M, params: BridgeParams<M>, count: number) =>
    app.evaluate(
      async (_electron, [name, input, times]) => {
        const { handlers } = (globalThis as unknown as Globals).kodaComputer;
        const ms: number[] = [];
        let failed = 0;
        for (let i = 0; i <= times; i += 1) {
          const from = performance.now();
          await handlers[name]?.(input).catch(() => (failed += 1));
          ms.push(performance.now() - from);
        }
        const [cold = 0, ...warm] = ms;
        const sorted = warm.sort((a, b) => a - b);
        const at = (part: number) => Math.round(sorted[Math.ceil(times * part) - 1] ?? 0);
        return { cold: Math.round(cold), median: at(0.5), p95: at(0.95), max: at(1), failed };
      },
      [method, params, count] as const,
    );
  const ask = (request: Ask) =>
    app.evaluate((_electron, input) => {
      const driver = (globalThis as unknown as Globals).kodaDriver;
      if (!driver) throw new Error('no driver');
      driver.last += 1;
      const id = driver.last;
      return new Promise<DriverReply>((resolve) => {
        driver.open.set(id, resolve);
        driver.port.postMessage({ id, ...input });
      });
    }, request);
  /** Many requests at once, of which nobody waits for an answer. */
  const flood = (requests: Ask[]) =>
    app.evaluate((_electron, all) => {
      const driver = (globalThis as unknown as Globals).kodaDriver;
      for (const request of all) driver?.port.postMessage({ id: (driver.last += 1), ...request });
    }, requests);

  return {
    call,
    timed,
    ask,
    flood,
    /** The process of the driver, by the name main gave it. */
    driverPid: () =>
      app.evaluate(
        ({ app: electron }) =>
          electron.getAppMetrics().find(({ name }) => name === 'Koda Computer Driver')?.pid,
      ),
    /** A session with its sign and an open driver. */
    async session() {
      const display = await app.evaluate(({ screen }) => String(screen.getPrimaryDisplay().id));
      const shown = {
        sessionId: SESSION,
        agentName: 'Nova',
        displayId: display,
        actionKey: null,
      };
      expect(await call('computer.indicator.show', shown)).toEqual({ value: { ok: true } });
      expect(await call('computer.startDriver', {})).toHaveProperty('value.driverEpoch');
      expect(await ask({ op: 'open', backend: 'robotjs' })).toMatchObject({ ok: true });
      return display;
    },
    /** The windows of Koda, by the page they show. */
    windows: () =>
      app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map((window) => ({
          app: window.webContents.getURL().startsWith('app://'),
          visible: window.isVisible(),
          focused: window.isFocused(),
          bounds: window.getBounds(),
          sandboxed: (
            window.webContents as unknown as {
              getLastWebPreferences(): { sandbox?: boolean } | null;
            }
          ).getLastWebPreferences()?.sandbox,
        })),
      ),
  };
}
export type ComputerRig = Awaited<ReturnType<typeof computerRig>>;
