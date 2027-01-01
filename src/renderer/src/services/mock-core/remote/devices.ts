import type { DeviceView } from '@koda/contracts/views/remote';
import type { MockContext, MockHandler, MockHandlers } from '../handlers/types';
import { fail, optionalKey, result, str } from '../kernel';
import type { InputOf } from '../../procedures';
import { checkScopes, type MockDevice } from './state';

const DAY = 86_400_000;
/** Null is a device without an end. */
export const endAfter = (now: number, days: number | null): string | null =>
  days === null ? null : new Date(now + days * DAY).toISOString();

const find = ({ state }: MockContext, id: string): MockDevice =>
  state.remote.devices.get(id) ?? fail('remote.device_not_found');

export function deviceView(ctx: MockContext, id: string): DeviceView {
  const { revoked, origin, ...row } = find(ctx, id);
  const expired = row.expiresAt !== null && Date.parse(row.expiresAt) <= ctx.kernel.now();
  const state = revoked ? 'revoked' : expired ? 'expired' : 'active';
  const here = ctx.state.remote.origin;
  return {
    ...row,
    state,
    current: false,
    ...(row.hostId === undefined && here !== null && here !== origin ? { stranded: true } : {}),
  };
}

const command =
  (path: string, work: (device: MockDevice, input: never, ctx: MockContext) => void): MockHandler =>
  (input, ctx) =>
    ctx.kernel.once(optionalKey(input), path, () => {
      const device = find(ctx, str(input, 'id'));
      work(device, input as never, ctx);
      const seq = ctx.state.remote.changed();
      return result(deviceView(ctx, device.id), seq);
    });

/** `remote.devices.*` and `remote.push.test`, as the computer that runs Koda asks them. */
export const deviceHandlers: MockHandlers = {
  'remote.devices.list': (_input, ctx) =>
    [...ctx.state.remote.devices.keys()].map((id) => deviceView(ctx, id)),
  'remote.devices.update': command(
    'remote.devices.update',
    (device, input: InputOf<'remote.devices.update'>) => {
      const { name, scopes, notifications, confirmOnDevice } = input;
      if (confirmOnDevice && !device.webauthnRegistered) fail('remote.webauthn_missing');
      if (name !== undefined) device.name = name.trim();
      if (scopes && device.hostId) checkScopes(scopes);
      if (scopes) device.scopes = [...scopes];
      if (notifications !== undefined) device.notifications = notifications;
      if (confirmOnDevice !== undefined) device.confirmOnDevice = confirmOnDevice;
    },
  ),
  'remote.devices.renew': command(
    'remote.devices.renew',
    (device, input: InputOf<'remote.devices.renew'>, ctx) => {
      if (device.revoked) fail('remote.device_revoked');
      const usual = ctx.state.remote.values().deviceLifetimeDays;
      device.expiresAt = endAfter(ctx.kernel.now(), input.days === undefined ? usual : input.days);
    },
  ),
  'remote.devices.revoke': (input, ctx) => {
    const device = find(ctx, str(input, 'id'));
    Object.assign(device, {
      revoked: true,
      notifications: false,
      confirmOnDevice: false,
      webauthnRegistered: false,
    });
    return result({ ok: true }, ctx.state.remote.changed());
  },
  'remote.devices.allowWebauthnRegistration': command('remote.devices.allow', (device) => {
    if (device.webauthnRegistered) fail('remote.webauthn_exists');
  }),
  'remote.devices.clearWebauthn': command('remote.devices.clear', (device) => {
    Object.assign(device, { webauthnRegistered: false, confirmOnDevice: false });
  }),
  'remote.push.test': (input, ctx) => {
    const device = find(ctx, str(input, 'deviceId'));
    // Nothing leaves the mock, so nothing is delivered to a device that never subscribed.
    return result({ delivered: device.notifications && !device.revoked }, ctx.kernel.head);
  },
};
