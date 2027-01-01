import { afterEach, describe, expect, it } from 'vitest';
import { toKodaError, type KodaError } from '@koda/contracts/errors';
import type { DeviceScope } from '@koda/contracts/procedure-meta';
import type { Principal } from '@koda/contracts/principal';
import { createInProcessClient } from './client';
import { roomAccess } from '../host-side/room';
import type { RpcGuards } from './ports';
import { openTestCore } from './testing';

let t: ReturnType<typeof openTestCore> | undefined;
afterEach(() => t?.close());

const DEVICE: Principal = 'device:dev_01JF0000000000000000000000';
const HOST: Principal = 'host:hst_01JF0000000000000000000000';
const AGENT_ID = 'agt_01JF0000000000000000000000';

function client(principal: Principal, scopes: DeviceScope[] = [], guards: Partial<RpcGuards> = {}) {
  t = openTestCore({}, undefined, { guards: { scopes: { scopesOf: () => scopes }, ...guards } });
  return createInProcessClient(t.core, principal);
}

/** The error of a call. A stub that was reached answers `rpc.not_found`: the guards let it in. */
async function outcome(call: Promise<unknown>): Promise<KodaError | 'ok'> {
  try {
    await call;
    return 'ok';
  } catch (error) {
    return toKodaError(error);
  }
}

async function code(call: Promise<unknown>): Promise<string> {
  const result = await outcome(call);
  return result === 'ok' ? 'ok' : result.code;
}

describe('storage accounting access', () => {
  it('starts a local recount', async () => {
    expect(await code(client('local-desktop').storage.recount({}))).toBe('ok');
  });
  it('checks a device scope before scheduling the job', async () => {
    expect(await code(client(DEVICE, []).storage.recount({}))).toBe('rpc.forbidden');
  });
});

describe('M4 path authority', () => {
  it('rejects archive authority on the public port and distinguishes a malformed picker reply', async () => {
    const local = client('local-desktop');
    const hostile = { grant: '0'.repeat(22), fromArchive: { path: 'local', agentId: AGENT_ID } };
    expect(await code(local.agents.importStage(hostile))).toBe('import.invalid');
    expect(await code(local.agents.importStage({ grant: '/local/profile' }))).toBe(
      'rpc.invalid_input',
    );
  });
  it('rejects local sources on a management connection before calling the handler', async () => {
    const remote = client(DEVICE, ['read', 'chat', 'manage']);
    const id = 'kno_01JF0000000000000000000000';
    expect(
      await code(
        remote.knowledge.addRepo({ agentId: AGENT_ID, source: { grant: '0'.repeat(22) } }),
      ),
    ).toBe('rpc.forbidden');
    expect(await code(remote.knowledge.setUntrusted({ id, untrusted: false }))).toBe(
      'rpc.forbidden',
    );
    expect(await code(remote.knowledge.setMediaReading({ id, readImages: 'model' }))).toBe(
      'rpc.forbidden',
    );
    expect(await code(remote.knowledge.setMediaReading({ id, transcribeMedia: true }))).toBe(
      'rpc.forbidden',
    );
    expect(await code(remote.app.pickGrants({ kind: 'file' }))).toBe('rpc.forbidden');
  });
});

describe('principals (L01 §5.9)', () => {
  it('refuses a remote principal the static scope does not cover', async () => {
    const none = client(DEVICE);
    const error = await outcome(none.system.ping({}));
    expect(error).toMatchObject({
      code: 'rpc.forbidden',
      messageRef: { params: { reason: 'scope' } },
    });
    t?.close();
    expect(await code(client(DEVICE, ['read']).system.ping({}))).toBe('ok');
  });

  it('refuses local-only procedures to devices and hosts with reason local_only', async () => {
    const device = client(DEVICE, ['read', 'manage']);
    expect(await outcome(device.agents.delete({ id: AGENT_ID, confirmName: 'Ada' }))).toMatchObject(
      { code: 'rpc.forbidden', messageRef: { params: { reason: 'local_only' } } },
    );
    t?.close();
    expect(await code(client(HOST, ['read']).system.info({}))).toBe('rpc.forbidden');
  });

  it('L09 §5.8.3: refuses remote-with-approval procedures to a host, for which nobody answers', async () => {
    const host = client(HOST, ['read', 'manage']);
    const error = await outcome(host.agents.duplicate({ id: AGENT_ID }));
    expect(error).toMatchObject({
      code: 'rpc.forbidden',
      messageRef: { params: { reason: 'approval' } },
    });
  });

  it("lets main's system client call only feed.changes and settings.all", async () => {
    const system = client('system');
    expect(await code(system.settings.all({}))).toBe('ok');
    expect(await code(system.system.info({}))).toBe('rpc.forbidden');
    expect(await code(system.system.ping({}))).toBe('rpc.forbidden');
  });

  it('refuses pairing, webhook and agent principals outside their procedures', async () => {
    for (const principal of ['pairing', 'webhook:aut_1', 'agent:agt_1'] as const) {
      const error = await outcome(client(principal, ['read']).system.ping({}));
      expect(error, principal).toMatchObject({
        code: 'rpc.forbidden',
        messageRef: { params: { reason: 'principal' } },
      });
      t?.close();
    }
    t = undefined;
  });
});

describe('scopeFor and accessFor on parsed input (L01 §3.2, L26 §5.1)', () => {
  it('lets a device write its own device keys with read', async () => {
    const device = client(DEVICE, ['read']);
    expect(await code(device.settings.set({ key: 'theme', value: 'dark' }))).toBe('ok');
  });

  it('asks manage for workspace keys (scopeFor)', async () => {
    const device = client(DEVICE, ['read']);
    const error = await outcome(device.settings.set({ key: 'timezone', value: 'UTC' }));
    expect(error).toMatchObject({
      code: 'rpc.forbidden',
      messageRef: { params: { reason: 'scope' } },
    });
    t?.close();
    const manager = client(DEVICE, ['read', 'manage']);
    expect(await code(manager.settings.set({ key: 'timezone', value: 'UTC' }))).toBe('ok');
  });

  it('refuses policy-L keys to any device (accessFor → local-only)', async () => {
    const device = client(DEVICE, ['read', 'manage']);
    const error = await outcome(device.settings.set({ key: 'launchAtLogin', value: true }));
    expect(error).toMatchObject({
      code: 'rpc.forbidden',
      messageRef: { params: { reason: 'local_only' } },
    });
    t?.close();
    expect(
      await code(client('local-desktop').settings.set({ key: 'launchAtLogin', value: true })),
      // Past the guards: the headless Core has no main to set the login item (L26 §5.7).
    ).toBe('core.no_host');
  });

  it('keeps a precheck on this computer, even in a patch with harmless fields (L18 §3.2)', async () => {
    const id = 'aut_01JF0000000000000000000000';
    const harmless = { id, patch: { name: 'New name', description: 'Same' } };
    const mixed = { id, patch: { ...harmless.patch, precheck: null } };
    const device = client(DEVICE, ['read', 'chat', 'manage']);
    // The stub answers `rpc.not_found`: the guards let the call in.
    expect(await code(device.automations.update(harmless))).toBe('rpc.not_found');
    for (const call of [
      device.automations.update(mixed),
      device.routines.update({ ...mixed, id: 'rtn_01JF0000000000000000000000' }),
      // No stored row says why it is off, so turning it on stays here.
      device.automations.setEnabled({ id, enabled: true }),
    ])
      expect(await outcome(call)).toMatchObject({
        code: 'rpc.forbidden',
        messageRef: { params: { reason: 'local_only' } },
      });
    expect(await code(device.automations.setEnabled({ id, enabled: false }))).toBe('rpc.not_found');
    t?.close();
    const desktop = client('local-desktop');
    expect(await code(desktop.automations.update(mixed))).toBe('rpc.not_found');
    expect(await code(desktop.automations.setEnabled({ id, enabled: true }))).toBe('rpc.not_found');
  });

  it("passes the owner's stored row to accessFor and fails closed without one", async () => {
    const loads: string[] = [];
    const device = client(DEVICE, ['read', 'manage'], {
      accessLoader: {
        load(path) {
          loads.push(path);
          return Promise.resolve(undefined);
        },
      },
    });
    expect(await code(device.agents.update({ id: AGENT_ID, rev: 1, patch: { name: 'Ada' } }))).toBe(
      'rpc.forbidden',
    );
    expect(loads).toEqual(['agents.update']);
  });

  it('parses input before accessFor: bad input is rpc.invalid_input, not forbidden', async () => {
    const device = client(DEVICE, ['read', 'manage']);
    expect(await code(device.settings.set({ key: '', value: 1 }))).toBe('rpc.invalid_input');
  });
});

describe('maxInputBytes (L01 §3.2)', () => {
  it('refuses inputs above the procedure limit before parsing', async () => {
    const local = client('local-desktop');
    const error = await outcome(local.streams.cancel({ streamId: 'x'.repeat(5_000) }));
    expect(error).toMatchObject({
      code: 'rpc.payload_too_large',
      messageRef: { params: { maxBytes: 4_096 } },
    });
  });
});

describe('connection authority (L15, L16)', () => {
  const id = 'mcp_01JF0000000000000000000000';
  const denied = { code: 'rpc.forbidden', messageRef: { params: { reason: 'local_only' } } };
  it('L15 AC 21 rejects server creation, consent, import and runtime installation from a device', async () => {
    const device = client(DEVICE, ['manage', 'read', 'chat']);
    expect(
      await outcome(
        device.mcp.createServer({
          name: 'service',
          scope: { kind: 'workspace' },
          transport: 'http',
          url: 'https://api.example.test/',
        }),
      ),
    ).toMatchObject(denied);
    expect(await outcome(device.mcp.consent({ id, configHash: 'a'.repeat(64) }))).toMatchObject(
      denied,
    );
    expect(await outcome(device.mcp.applyImport({ candidates: [] }))).toMatchObject(denied);
    expect(await outcome(device.mcp.installRuntime({ kind: 'node' }))).toMatchObject(denied);
  });
  it('requires local authority to enable a server, tool, or scope', async () => {
    const device = client(DEVICE, ['manage']);
    expect(await outcome(device.mcp.setEnabled({ id, enabled: true }))).toMatchObject(denied);
    expect(
      await outcome(device.mcp.setToolEnabled({ serverId: id, name: 'query', enabled: true })),
    ).toMatchObject(denied);
    expect(
      await outcome(
        device.integrations.setScopeEnabled({ id: 'github', scopeId: 'read', enabled: true }),
      ),
    ).toMatchObject(denied);
  });
  it('fails closed for membership and grant changes without proof of reduction', async () => {
    const device = client(DEVICE, ['manage']);
    expect(
      await outcome(
        device.integrations.setAccountAgents({
          id: 'github',
          accountId: 'acc_01JF0000000000000000000000',
          agentIds: [],
        }),
      ),
    ).toMatchObject(denied);
    expect(
      await outcome(
        device.integrations.setAgentAccess({
          id: 'github',
          agentId: AGENT_ID,
          access: 'read',
          askFirst: true,
        }),
      ),
    ).toMatchObject(denied);
  });
});

describe('a Core that serves the room of a host (L24b §5.18.1)', () => {
  const ALL: DeviceScope[] = ['read', 'chat', 'approve', 'manage'];
  const guarded = (principal: Principal, scopes = ALL) =>
    client(principal, scopes, { room: roomAccess });
  const forbidden = async (call: Promise<unknown>) => (await code(call)) === 'rpc.forbidden';

  it('refuses everything outside its own table, also with every scope there is', async () => {
    const device = guarded(DEVICE);
    expect(await forbidden(device.agents.list({}))).toBe(true);
    expect(await forbidden(device.hosts.list({}))).toBe(true);
    expect(await forbidden(device.settings.all({}))).toBe(true);
    expect(await forbidden(device.guardrails.releaseKillSwitch({ confirm: true }))).toBe(true);
    expect(await forbidden(device.runs.listActive({}))).toBe(false);
  });

  it('asks for the scope of its table, and not for the one of the desktop', async () => {
    const reader = guarded(DEVICE, ['read']);
    expect(await forbidden(reader.runs.listActive({}))).toBe(false);
    expect(await forbidden(reader.guardrails.engageKillSwitch({}))).toBe(true);
    const approver = guarded(DEVICE, ['read', 'approve']);
    expect(await forbidden(approver.guardrails.engageKillSwitch({}))).toBe(false);
  });

  it('leaves the desktop of that host as it was', async () => {
    expect(await forbidden(guarded('local-desktop').agents.list({}))).toBe(false);
  });
});
