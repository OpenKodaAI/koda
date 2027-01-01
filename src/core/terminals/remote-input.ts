import * as z from 'zod';
import { isId, type Id } from '@koda/contracts/ids';
import { CodeLabelSchema } from '@koda/contracts/entities/code';
import { KodaError, toIso } from '../kernel';
import type { TerminalDeps, TerminalRemoteInput } from './ports';

// TerminalView.remoteInput must always fit the frozen projection.
const MAX_GRANTS = 100;
const GRANT_MS = 8 * 60 * 60 * 1000;
const deviceSchema = z.object({
  name: CodeLabelSchema,
  expiresAt: z.int().positive(),
  signal: z.instanceof(AbortSignal),
});
type Device = z.infer<typeof deviceSchema>;
type DeviceId = Id<'dev'>;
type Grant = {
  device: AbortSignal;
  process: AbortSignal;
  until: number;
  remove(): void;
};

export function terminalInput(d: TerminalDeps) {
  const tabs = new Map<string, Map<DeviceId, Grant>>();
  function device(deviceId: string) {
    try {
      const result = deviceSchema.safeParse(d.remote?.device(deviceId));
      if (result.success && !result.data.signal.aborted && result.data.expiresAt > d.clock.now())
        return result.data;
    } catch {
      // A device lookup failure cannot authorize input or prevent local use.
    }
    return undefined;
  }
  function visible(id: string, deviceId: DeviceId) {
    const grant = tabs.get(id)?.get(deviceId);
    if (!grant || grant.process.aborted || grant.until <= d.clock.now()) return;
    const current = device(deviceId);
    if (current?.signal !== grant.device) return;
    const deviceName = d.redactor.redact(current.name).text.slice(0, 256);
    return { deviceId, deviceName, until: toIso(Math.min(grant.until, current.expiresAt)) };
  }
  const listForTerminal: TerminalRemoteInput['listForTerminal'] = (id) => {
    const result: ReturnType<TerminalRemoteInput['listForTerminal']> = [];
    for (const deviceId of tabs.get(id)?.keys() ?? []) {
      const view = visible(id, deviceId);
      if (view) result.push(view);
    }
    return result;
  };
  function changed(id: string) {
    d.db.write((tx) => d.feed.append(tx, [{ topic: 'terminals', entityId: id, op: 'upsert' }]));
  }
  function end(id: string, deviceId?: string) {
    const grants = tabs.get(id);
    if (!grants) return 0;
    let ended = 0;
    for (const [key, grant] of grants) {
      if (deviceId !== undefined && deviceId !== key) continue;
      if (visible(id, key)) ended++;
      grant.remove();
    }
    if (ended) changed(id);
    return ended;
  }
  function has(id: string, deviceId: DeviceId, current: Device, process: AbortSignal) {
    const grant = tabs.get(id)?.get(deviceId);
    return (
      grant?.device === current.signal && grant.process === process && grant.until > d.clock.now()
    );
  }
  function write<T>(
    id: string,
    deviceId: DeviceId,
    current: Device,
    process: AbortSignal,
    at: number,
    send: () => T,
  ): T {
    if (has(id, deviceId, current, process)) return send();
    const grants = tabs.get(id) ?? new Map<DeviceId, Grant>();
    const previous = grants.get(deviceId);
    if (!previous && grants.size >= MAX_GRANTS) throw new KodaError('rpc.rate_limited');
    const result = send();
    if (process.aborted || current.signal.aborted) return result;
    previous?.remove();
    const until = Math.min(current.expiresAt, at + GRANT_MS);
    const lifetime = AbortSignal.any([current.signal, process]);
    function expire() {
      remove();
      changed(id);
    }
    function remove() {
      cancel();
      lifetime.removeEventListener('abort', expire);
      grants.delete(deviceId);
      if (!grants.size) tabs.delete(id);
    }
    const cancel = d.clock.setTimer(until - d.clock.now(), expire);
    lifetime.addEventListener('abort', expire, { once: true });
    grants.set(deviceId, { device: current.signal, process, until, remove });
    tabs.set(id, grants);
    changed(id);
    return result;
  }
  return {
    device,
    has,
    write,
    listForTerminal,
    end,
    grantFor(deviceId: string, id: string) {
      if (!isId('dev', deviceId)) return null;
      const item = visible(id, deviceId);
      return item ? { until: item.until } : null;
    },
    close() {
      for (const grants of tabs.values()) for (const grant of grants.values()) grant.remove();
    },
  };
}
