import type { BridgeParams, BridgeResult, CoreToMainMethod } from '@koda/contracts/host-bridge';
import { KodaError } from '@koda/contracts/errors';

export type ComputerMethod = Extract<
  CoreToMainMethod,
  `computer.${string}` | `os.globalShortcut.${string}`
>;
export type ComputerHandlers = {
  [M in ComputerMethod]: (params: BridgeParams<M>) => Promise<BridgeResult<M>>;
};

const refuse = (method: ComputerMethod) =>
  Promise.reject(new KodaError('core.internal', { detail: `${method} has no desktop here` }));

/** A process without a desktop controls none and finds no shortcut. */
export const NO_COMPUTER: ComputerHandlers = {
  'os.globalShortcut.register': () => refuse('os.globalShortcut.register'),
  'os.globalShortcut.unregister': () => refuse('os.globalShortcut.unregister'),
  'computer.displays': () => refuse('computer.displays'),
  'computer.capture': () => refuse('computer.capture'),
  'computer.startDriver': () => refuse('computer.startDriver'),
  'computer.indicator.show': () => refuse('computer.indicator.show'),
  'computer.indicator.update': () => refuse('computer.indicator.update'),
  'computer.indicator.hide': () => refuse('computer.indicator.hide'),
  'computer.browserProcess': () => refuse('computer.browserProcess'),
  'computer.approvalPanel.show': () => refuse('computer.approvalPanel.show'),
  'computer.approvalPanel.update': () => refuse('computer.approvalPanel.update'),
  'computer.approvalPanel.hide': () => refuse('computer.approvalPanel.hide'),
  'computer.selfTest': () => refuse('computer.selfTest'),
  'computer.wasInjected': () => refuse('computer.wasInjected'),
  'computer.permissions': () => refuse('computer.permissions'),
  'computer.requestPermission': () => refuse('computer.requestPermission'),
};

/** The desktop is made when the app is ready, after the supervisor that carries its calls. */
export function lateComputer(
  computer: () => { handlers: ComputerHandlers } | undefined,
): ComputerHandlers {
  const late = <M extends ComputerMethod>(method: M): ComputerHandlers[M] =>
    ((params: BridgeParams<M>) =>
      (computer()?.handlers ?? NO_COMPUTER)[method](params)) as ComputerHandlers[M];
  return Object.fromEntries(
    (Object.keys(NO_COMPUTER) as ComputerMethod[]).map((method) => [method, late(method)]),
  ) as ComputerHandlers;
}
