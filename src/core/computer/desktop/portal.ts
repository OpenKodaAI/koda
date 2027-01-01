import type { Display } from '@koda/contracts/computer-bridge';
import { KodaError } from '../../kernel';
import type { InputDriver } from '../ports';
import { isStreamOf, onStream } from './place';
import type { DriverConnection } from './port';

/** The one secret of the driver (R4496), in the vault of L03 §5.3. */
export interface PortalTokens {
  /** Undefined: there is none, or the vault is locked. Then the portal asks the person. */
  read(): Promise<string | undefined>;
  /** Takes the place of the one before in one step. */
  keep(token: string): Promise<void>;
  forget(): Promise<void>;
}

/** The person said no, or gave another screen than the one of the session. */
const refused = () =>
  new KodaError('computer.permission_missing', { params: { permission: 'accessibility' } });

/**
 * Opens the portal of a Wayland session (L23 §5.4). The answer of the driver has no stream when the
 * person said no.
 */
export async function openPortal(
  connected: DriverConnection,
  deps: { screens(): Promise<Display[]>; tokens: PortalTokens | undefined; display: Display },
): Promise<InputDriver> {
  const { screens, tokens, display } = deps;
  const { driver, stream, restoreToken } = await connected.open(
    'wayland-portal',
    await tokens?.read(),
  );
  if (!stream) throw refused();
  if (!isStreamOf(stream, display, await screens())) {
    // With this token the portal would give the same screen again and ask nobody.
    await tokens?.forget();
    throw refused();
  }
  // The one that opened this session is used up.
  if (restoreToken) await tokens?.keep(restoreToken);
  return onStream(driver, stream, display);
}
